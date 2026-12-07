#!/usr/bin/env bash
# Weekly copy of the PRODUCTION database to this Mac, independent of Cloudflare R2.
#
# Why: Litestream -> R2 is prod's only other backup, and it was silently broken
# Sep 21 - Oct 30, 2026. This job pulls a copy straight from the Fly machine.
#
# How: over `flyctl ssh`, run better-sqlite3's online backup API on the machine
# (safe while the app is writing), download the file with `flyctl ssh sftp get`,
# delete the temp copy on the machine, then check it locally:
#   - PRAGMA integrity_check must be "ok"
#   - newest health_snapshots row must be at most STALE_DAYS old
# Any failure sends a Discord alert via home-ai's job-alert.sh.
#
# Output: $FITLOCAL_PROD_BACKUP_DIR (default ~/fitlocal-backups/prod)/fitlocal-prod-YYYYMMDD-HHMMSS.db
# Keeps the newest KEEP (default 12) copies.
#
# Needs: ~/.config/fly.env with FLY_API_TOKEN (app-scoped deploy token for fitlocal-app).
# Install the weekly schedule with scripts/install-prod-backup.sh.
set -euo pipefail

APP="fitlocal-app"
FLYCTL="${FLYCTL:-$HOME/.fly/bin/flyctl}"
DEST_DIR="${FITLOCAL_PROD_BACKUP_DIR:-$HOME/fitlocal-backups/prod}"
KEEP="${KEEP:-12}"
STALE_DAYS="${STALE_DAYS:-10}"
REMOTE_TMP="/tmp/fl-weekly-backup.db"
HOME_AI="$HOME/Projects/home-ai/scripts"
LOG="$(mktemp -t fitlocal-prod-backup)"

alert() {
  # $1 = short reason. Full log tail goes on stdin to job-alert.
  echo "[backup-prod-db] FAILED: $1" >&2
  if [[ -x "$HOME_AI/job-alert.sh" ]]; then
    { echo "$1"; echo "---"; tail -c 900 "$LOG"; } | "$HOME_AI/job-alert.sh" "FitLocal weekly prod DB backup failed"
  fi
  rm -f "$LOG"
  exit 1
}

run() { "$@" >>"$LOG" 2>&1; }

# The Mac may have just woken up; wait for the network if the helper exists.
if [[ -x "$HOME_AI/wait-for-network.sh" ]]; then
  "$HOME_AI/wait-for-network.sh" >>"$LOG" 2>&1 || alert "network never came up"
fi

[[ -f "$HOME/.config/fly.env" ]] || alert "missing ~/.config/fly.env"
set -a; source "$HOME/.config/fly.env"; set +a
[[ -x "$FLYCTL" ]] || alert "flyctl not found at $FLYCTL"

mkdir -p "$DEST_DIR"
TS="$(date +%Y%m%d-%H%M%S)"
DEST="$DEST_DIR/fitlocal-prod-$TS.db"
TMP="$DEST.partial"

# 1. Online backup on the machine.
NODE_JS="const D=require('/app/node_modules/better-sqlite3');const db=new D(process.env.DATABASE_PATH,{readonly:true});db.backup('$REMOTE_TMP').then(()=>{console.log('BACKUP_OK');db.close()}).catch(e=>{console.error(e);process.exit(1)})"
run "$FLYCTL" ssh console -a "$APP" -C "node -e \"$NODE_JS\"" || alert "remote backup command failed"
grep -q BACKUP_OK "$LOG" || alert "remote backup did not report success"

# 2. Download, then always try to remove the temp copy on the machine.
GET_RC=0
run "$FLYCTL" ssh sftp get -a "$APP" "$REMOTE_TMP" "$TMP" || GET_RC=$?
run "$FLYCTL" ssh console -a "$APP" -C "rm -f $REMOTE_TMP" || true
[[ $GET_RC -eq 0 && -s "$TMP" ]] || { rm -f "$TMP"; alert "download failed"; }

# 3. Verify.
if ! sqlite3 "$TMP" "PRAGMA integrity_check;" | grep -qx ok; then
  mv "$TMP" "$DEST.corrupt"
  alert "integrity check failed (kept as $DEST.corrupt)"
fi
NEWEST="$(sqlite3 "$TMP" "SELECT max(date) FROM health_snapshots;")"
CUTOFF="$(date -v-"${STALE_DAYS}"d +%Y-%m-%d)"
mv "$TMP" "$DEST"
rm -f "$TMP-shm" "$TMP-wal"
if [[ -z "$NEWEST" || "$NEWEST" < "$CUTOFF" ]]; then
  alert "backup saved to $DEST, but the newest health row is ${NEWEST:-none} (older than $STALE_DAYS days) - is prod still receiving data?"
fi

echo "[backup-prod-db] wrote $DEST ($(du -h "$DEST" | cut -f1)), newest health row $NEWEST"

# 4. Retention: keep the newest $KEEP copies.
ls -1t "$DEST_DIR"/fitlocal-prod-*.db 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f "$old" && echo "[backup-prod-db] pruned $old"
done
rm -f "$LOG"
