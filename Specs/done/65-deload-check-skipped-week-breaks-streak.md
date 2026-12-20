# 65: A skipped week breaks the deload "rising volume" streak

No dependencies.

## Goal

`GET /deload-check` (`routes/recovery.ts`, about line 152) groups the last 56
days of performed volume by Monday-based week and counts how many weeks in a
row volume rose. The query only returns weeks that have at least one set, so a
week with no training is missing from `rows`. The loop then compares the week
before the gap with the week after it as if they were neighbours. Example:
volume of 1000 (week A), nothing (week B), 1200 (week C), 1400 (week D), 1600
(week E) counts 3 straight rising weeks (C over A, D over C, E over D) and, in a cut, tells the lifter to
deload after a week off. A week off is exactly the recovery a deload is for:
it must reset the count, and a week that follows an empty week is not "a rise"
(there is nothing to be higher than).

## Scope

In, `packages/api/src/routes/recovery.ts`, `/deload-check` only:
1. After the query, build a full list of weeks: from `rows[0].week` to the last
   week that has data, stepping 7 days with `addDays` (already imported), using
   `weeklyVolume` 0 for a week with no row. Run the "consecutive rising weeks"
   loop on this filled list.
2. Keep the "Not enough data (need 3+ weeks)" check on the number of weeks that
   have data (`rows.length`), not on the filled list.
   A rise counts only when the earlier week has volume above 0 and the later
   week is higher: `prev > 0 && cur > prev`. In the example above the count is 2
   (E over D, D over C; C over the empty week B does not count).
3. `weeklyVolumes` in the response lists the filled weeks (a skipped week shows
   `{ week, volume: 0 }`). The only reader, the home page, uses `suggest` and
   `message`, not `weeklyVolumes`; confirm that with a search of
   `packages/web/src` before you change it.
4. Do not change how the current (possibly partial) week is treated; see
   `draft-deload-current-week.md`.

Tests (API, Vitest), in `routes/calendar-rollups.test.ts` inside the existing
`GET /deload-check` describe block, using that block's `logWorkout`/`freeze`
helpers and week-seeding style:
- Weeks with volume 1000, (none), 1200, 1400, 1600 (oldest first, the last
  one finished): `consecutiveWeeks` is 2 and `suggest` is false (it was 3
  before this change).
- Weeks 1000, 1200, 1400 then a skipped week then 1500, 1600: `consecutiveWeeks`
  is 1.
- Four rising weeks with no gap still suggest a deload (existing test), and in
  a cut or lean-out three rising weeks still do (existing test).
- Existing cases in that block pass unchanged (an empty week is not in them).
- A skipped week appears in `weeklyVolumes` with volume 0.

Out: the rule for the current partial week, thresholds, the home page.

## Done when

Tests, build, lint pass.
