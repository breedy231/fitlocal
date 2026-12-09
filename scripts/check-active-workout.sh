#!/usr/bin/env bash
# Pre-deploy guard: detect an in-progress workout session on production before a
# `fly deploy` restarts the single Fly machine (which would drop the connection
# and risk in-flight set PATCHes). See issue #60.
#
# "Active workout session" definition (kept deliberately simple/defensible):
#   A workout dated TODAY (server-side date, America/Chicago) that has at least
#   one uncompleted set (`completed = false`) AND shows recent activity.
#   Unticked sets of stretch/mobility moves (names matching MOBILITY_PATTERN in
#   packages/shared/src/mobility.ts) don't count: finishing a workout leaves
#   them unticked on purpose. A drift test keeps the copy below in sync.
#
#   "Recent activity" uses the session timestamps the log page stamps (#72):
#   `endedAt` is rewritten every time the page is hidden or closed and when the
#   workout is finished, so it is really "last seen". A workout counts as active
#   only if its last-seen time (endedAt, else startedAt) is within the last
#   FITLOCAL_ACTIVE_WINDOW_MIN minutes (default 45). A workout finished with
#   sets left unticked, or abandoned hours ago, no longer blocks deploys.
#   A workout with neither timestamp was imported, not logged live: not active.
#
# Exit codes:
#   0  no active workout found  -> safe to deploy
#   1  could not determine state (API unreachable / auth / parse error)
#   2  an active workout WAS found -> caller should warn + require confirmation
#
# Usage:
#   scripts/check-active-workout.sh
#   Reads FITLOCAL_API_KEY from the environment, or from .env if present.
#   Override the target with FITLOCAL_API_BASE (defaults to prod).

set -euo pipefail

API_BASE="${FITLOCAL_API_BASE:-https://fitlocal-app.fly.dev/api}"

# Load the API key from .env if not already in the environment.
if [[ -z "${FITLOCAL_API_KEY:-}" ]]; then
  ENV_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.env"
  if [[ -f "$ENV_FILE" ]]; then
    # Source rather than `export $(grep … | xargs)`: when the key is missing that
    # runs a bare `export`, which prints every environment variable (secrets
    # included) to stdout.
    set -a
    # shellcheck disable=SC1090
    source "$ENV_FILE"
    set +a
  fi
fi

if [[ -z "${FITLOCAL_API_KEY:-}" ]]; then
  echo "check-active-workout: FITLOCAL_API_KEY not set (env or .env)" >&2
  exit 1
fi

# Today in the user's timezone — workout dates are stored as local YYYY-MM-DD.
# FITLOCAL_CHECK_TODAY overrides the reference date (for testing the clean path).
TODAY="${FITLOCAL_CHECK_TODAY:-$(TZ=America/Chicago date +%F)}"

# Fetch recent workouts. The list endpoint exposes `date` + `setCount` but not
# per-set completion, so we use it only to find today's workout id(s), then hit
# the detail endpoint for completion state.
LIST_JSON="$(curl -sf -H "Authorization: Bearer $FITLOCAL_API_KEY" \
  "$API_BASE/workouts?limit=10")" || {
    echo "check-active-workout: could not reach $API_BASE/workouts" >&2
    exit 1
  }

# Collect today's workout ids (those with at least one set).
TODAY_IDS="$(printf '%s' "$LIST_JSON" | TODAY="$TODAY" python3 -c '
import json, os, sys
today = os.environ["TODAY"]
try:
    workouts = json.load(sys.stdin)
except Exception:
    sys.exit(3)
ids = [str(w["id"]) for w in workouts
       if w.get("date") == today and (w.get("setCount") or 0) > 0]
print(" ".join(ids))
')" || { echo "check-active-workout: failed to parse workouts list" >&2; exit 1; }

if [[ -z "$TODAY_IDS" ]]; then
  echo "check-active-workout: no workout dated $TODAY with sets — safe to deploy."
  exit 0
fi

WINDOW_MIN="${FITLOCAL_ACTIVE_WINDOW_MIN:-45}"

# Copy of MOBILITY_PATTERN.source (packages/shared/src/mobility.ts), matched
# case-insensitively. A quoted heredoc keeps the quotes and backslashes literal.
MOBILITY_RE="$(cat <<'MOBILITY_RE_EOF'
stretch|foam roll|cat[\s-]?cow|child'?s pose|(?:up|down)(?:ward)? dog|\bpigeon\b|\bpose\b|\bcircle|leg swing|\binchworm\b|world'?s greatest|thread the needle|90\/90|\bscorpion\b|dead hang|hip flexor|bird dog(?!\s*row)|\bwall slide|\b(?:shoulder|scapular) squeeze(?!\s*press)
MOBILITY_RE_EOF
)"
export MOBILITY_RE

# FITLOCAL_CHECK_NOW (ISO-8601 UTC) overrides the clock, for testing.
NOW_ISO="${FITLOCAL_CHECK_NOW:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"

# For each of today's workouts, check the detail endpoint for uncompleted sets.
for id in $TODAY_IDS; do
  DETAIL="$(curl -sf -H "Authorization: Bearer $FITLOCAL_API_KEY" \
    "$API_BASE/workouts/$id")" || {
      echo "check-active-workout: could not fetch workout $id detail" >&2
      exit 1
    }
  RESULT="$(printf '%s' "$DETAIL" | NOW_ISO="$NOW_ISO" python3 -c '
import json, os, re, sys
from datetime import datetime, timezone
mobility = re.compile(os.environ["MOBILITY_RE"], re.IGNORECASE)
def parse(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(timezone.utc)
w = json.load(sys.stdin)
total = incomplete = 0
for ex in w.get("exercises", []):
    if mobility.search((ex.get("exercise") or {}).get("name") or ""):
        continue  # stretch/mobility moves are ignored, ticked or not
    for s in ex.get("sets", []):
        total += 1
        if not s.get("completed"):
            incomplete += 1
notes = (w.get("notes") or "").strip().replace("\t", " ").replace("\n", " ")
seen = w.get("endedAt") or w.get("startedAt")
idle = "none"
if seen:
    idle = str(int((parse(os.environ["NOW_ISO"]) - parse(seen)).total_seconds() // 60))
print(f"{incomplete}\t{total}\t{idle}\t{notes}")
')" || { echo "check-active-workout: failed to parse workout $id" >&2; exit 1; }

  incomplete="$(printf '%s' "$RESULT" | cut -f1)"
  total="$(printf '%s' "$RESULT" | cut -f2)"
  idle="$(printf '%s' "$RESULT" | cut -f3)"
  notes="$(printf '%s' "$RESULT" | cut -f4)"

  if [[ "$incomplete" -gt 0 && "$idle" == "none" ]]; then
    echo "check-active-workout: workout #$id has $incomplete of $total sets uncompleted but no session timestamps (imported, not logged live) — not active."
  elif [[ "$incomplete" -gt 0 && "$idle" -ge "$WINDOW_MIN" ]]; then
    echo "check-active-workout: workout #$id has $incomplete of $total sets uncompleted but was last seen $idle min ago (window ${WINDOW_MIN} min) — not active."
  elif [[ "$incomplete" -gt 0 ]]; then
    echo "check-active-workout: ACTIVE WORKOUT DETECTED" >&2
    echo "  workout #$id ($TODAY${notes:+, \"$notes\"}): $incomplete of $total sets still uncompleted, last seen $idle min ago." >&2
    echo "  Deploying now restarts the Fly machine and may interrupt the session." >&2
    exit 2
  fi
done

echo "check-active-workout: no active session in today's workout(s) [$TODAY_IDS] — safe to deploy."
exit 0
