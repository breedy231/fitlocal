# 85: Exercise search can leave out stretches before the 20-row cap

No dependencies. Edits `routes/exercises.ts`, its test, and
`packages/web/src/lib/workout/AddExerciseSheet.svelte`.

## Goal

`GET /exercises/search` returns at most 20 rows (`.limit(20)` in SQL). The Add
Exercise sheet on the log page then drops stretch and foam-roll moves on the
client (`hideMobilityFromSearch`, spec 18). When many mobility moves match
(for example the query "hip", "shoulder" or "chest"), they can fill the first
20 rows and the sheet shows few or no real exercises even though more
exist. The cap is applied before the filter. (Noted in `NIGHT_TODOS.md`.)

I did not run a repro (no `node_modules` in the planning worktree); the order
of cap then filter is visible in the two files.

## Scope

1. `routes/exercises.ts`, `/exercises/search`: accept an optional query param
   `mobility` with value `exclude` (add a querystring schema:
   `q` string, `mobility` enum `['exclude']`, both optional, matching the
   style used elsewhere in the file). When `mobility=exclude` and the trimmed
   `q` does not itself match `MOBILITY_PATTERN` (import it from
   `fitlocal-shared`; it is already how the generate route does it), run the
   same query without `.limit(20)`, drop rows whose `name` matches
   `MOBILITY_PATTERN`, and return the first 20 that remain. Without the param,
   behaviour is unchanged (SQL limit 20).
2. `AddExerciseSheet.svelte`: request
   `/exercises/search?q=...&mobility=exclude`. Keep `hideMobilityFromSearch` as it is.
3. Do not change the other callers of `/exercises/search` (they want mobility
   moves: the injury card and settings exclusion list, or have not been asked).

Tests, in the existing exercises route test file (find the one that tests
`/exercises/search`; if none, add `routes/exercises.search.test.ts` with the
same temp-DB setup other route tests use):
- Seed 25 made-up exercises named `Test Hip Stretch 01..25` and 3 named
  `Test Hip Thrust A..C`. `?q=Test Hip&mobility=exclude` returns exactly the 3
  thrusts (fails before: returns 20 stretches).
- Same query without the param returns 20 rows (unchanged).
- `?q=stretch&mobility=exclude` (the query itself is mobility) returns 20 rows
  that include stretches.
- A bad value `?mobility=include` is a 400.

Out of scope: the other search callers, ranking, a UI change.

When done, remove the `NIGHT_TODOS.md` line that begins
`packages/api/src/routes/exercises.ts:69 /exercises/search caps at 20 rows`.

## Done when

New tests fail before and pass after; build, API and web tests, lint,
`svelte-check` (a `.svelte` file changed) pass.
