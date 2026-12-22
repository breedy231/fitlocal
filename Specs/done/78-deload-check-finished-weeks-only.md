# 78: The deload check uses only finished weeks

Depends on spec 65 (done): the loop that fills skipped weeks is already in
`routes/recovery.ts`.

## Goal

Brendan's decision (2026-12-20): `GET /deload-check` uses only finished weeks.
The current, unfinished week (Monday to Sunday, Central time) is left out. Today
the newest week it sees is this week, which is only partly done: early in the
week its small volume is below last week's, so the "weeks in a row going up"
count drops to 0, and late in the week the count can jump. With this change the
answer only moves once a week, on Monday.

## Scope

In, `packages/api/src/routes/recovery.ts`, `/deload-check` only:
1. After the query, drop the row whose `week` equals `mondayOf(localDate())`
   (`mondayOf` and `localDate` are already imported). Everything after that
   (the "need 3+ weeks" check on `rows.length`, the gap fill from `rows[0].week`
   to the last week with data, the rising-weeks loop, `weeklyVolumes`) runs on
   the remaining rows. Gap fill stops at the last finished week with data, as
   today, so a week off just before the current week does not appear in
   `weeklyVolumes` unless a later finished week has data.
2. Update the comments to say the current week is excluded and why.
3. Keep `reason`, `message`, the thresholds and the response shape unchanged.
   Search `packages/web/src` to confirm the home page only reads `suggest` and
   `message`.

Tests, `routes/calendar-rollups.test.ts`, `GET /deload-check` block (helpers
`logWorkout`, `seedWeeks`, `freeze`):
- Many existing tests freeze mid-week with the newest seeded week being the
  current week (for example frozen Wednesday 2099-06-17 with data on Monday
  2099-06-15). Under the new rule that week is excluded, so move each of those
  tests' frozen date to the following Monday or later (for example 2099-06-22)
  so the seeded weeks are finished, and keep every existing assertion.
  Do not weaken assertions to make a test pass.
- New, clock frozen on a Tuesday (2099-06-16, 2099-06-15 is the Monday): weeks
  May 18, May 25, Jun 1, Jun 8 rising (10, 20, 30, 40 sets) plus a big current
  week (Jun 15, 50 sets) give `consecutiveWeeks` 3, not 4, and the current
  week is absent from `weeklyVolumes`. Same data with only a tiny current week
  (1 set) gives the same answer (a quiet Monday no longer breaks the count).
- New, frozen on a Sunday (2099-06-21, still the Jun 15 week): the current week
  is still excluded; the result equals the Tuesday result. Freeze the Monday
  after (2099-06-22): the Jun 15 week is now counted and `consecutiveWeeks` is 4.
- New: only 3 finished weeks plus a current week with data is still "Not enough
  data" only if finished weeks with data are fewer than 3; with exactly 3
  finished weeks the rest of the logic runs. Pin both sides.
- Time zone: freeze `2099-06-22T03:00:00Z` (9 pm Sunday in Chicago, still the
  Jun 15 week) and check the current week is still excluded (the other tests in
  this file already use this style with `freeze`).

Out of scope: thresholds, the cut and lean-out rule, the home page, any other
route.

## Done when

The current week never changes the count; tests, build and lint pass.
