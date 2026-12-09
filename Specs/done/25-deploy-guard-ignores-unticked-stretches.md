# 25: Deploy guard ignores unticked stretch sets

## Goal

`scripts/check-active-workout.sh` (run by `.github/workflows/deploy.yml` before
`fly deploy`) counts every `completed = false` set as unfinished work. Since
spec 22, finishing a workout leaves unticked stretch sets as they are, so a
finished workout with unticked stretches reads as "active" for the 45-minute
window and delays the deploy.

Brendan's decision (2026-12-08): **unticked stretch sets are ignored by the
deploy guard**, the same rule as spec 22. "Stretch move" = the exercise name
matches `MOBILITY_PATTERN` (`packages/shared/src/mobility.ts`).

## Scope

In:
- `scripts/check-active-workout.sh`: in the per-workout Python block, skip
  exercises whose name matches the mobility pattern when counting `total` and
  `incomplete`. Use a Python copy of the regex with `re.IGNORECASE` (the
  pattern uses only syntax Python `re` supports). Read how the detail response
  names the exercise (`GET /workouts/:id`) before you write the lookup.
- A drift test: a vitest test (in the package whose test setup fits best,
  likely `packages/shared`) that reads the script and asserts the Python
  pattern string equals `MOBILITY_PATTERN.source`. A future change to one
  without the other must fail the build.
- A behavior test for the script. Drive it with `FITLOCAL_API_BASE`,
  `FITLOCAL_API_KEY`, `FITLOCAL_CHECK_TODAY` and `FITLOCAL_CHECK_NOW`
  against a fake API (a local `127.0.0.1` HTTP server started by the test, on
  port 0). Never hit production. If the sandbox blocks the local server, stop
  and report under NEEDS INPUT; do not skip the test silently.
- Delete the NIGHT_TODOS.md line that starts
  `- scripts/check-active-workout.sh:100-123`.

Out:
- The 45-minute window, the timestamp rules, exit codes, and the workflow file.
- The API, DB, and web app.

## Behavior (all: workout dated today, last seen 5 min ago)

| workout | exit | message |
|---|---|---|
| lifts all ticked, 4 stretch sets unticked | 0 | not active |
| 1 lift set unticked, stretches unticked | 2 | ACTIVE, count says 1 unfinished (stretches not counted) |
| only stretches, none ticked | 0 | not active |
| lifts all ticked, no stretches | 0 | unchanged from today |

## Done when

- Tests for each row; rows 1 and 3 fail before the change.
- Drift test passes, and fails if you change one character of either pattern
  (check by hand, then restore).
- Build, API tests, and lint pass.
- Move this file to `Specs/done/`.
