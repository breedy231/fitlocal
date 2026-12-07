# 13: Calendar report drops the muscles of multi-muscle exercises

## Goal

`GET /reports/calendar` in `packages/api/src/routes/reports.ts` returns, per
day, `primaryMuscles`: the muscles trained that day (the history page's month
calendar reads it). It loses data for any exercise with more than one primary
muscle. Prove it with a failing test, then fix it.

## The bug (read the handler first)

The query selects `GROUP_CONCAT(DISTINCT e.primary_muscles) as muscleGroups`.
`primary_muscles` is a JSON array stored as text, so the value is JSON arrays
joined by commas. The handler then does

```ts
(r.muscleGroups || '').split(',').flatMap(g => { try { return JSON.parse(g); } catch { return []; } })
```

Splitting on `,` also splits **inside** each array. Concrete input: a day with
Bench Press (`["chest","triceps"]`) and Row (`["back"]`) gives
`muscleGroups = '["chest","triceps"],["back"]'`. The pieces are `["chest"`,
`"triceps"]` and `["back"]`; the first two are not valid JSON and are silently
dropped. Result today: `["back"]`. Correct: `["chest","triceps","back"]`.
A day with only Bench Press returns `[]`.

## Tests (write first; they must fail before the fix)

Add to `packages/api/src/routes/reports.test.ts`, using that file's existing
setup and helpers (read it first; it points `DATABASE_PATH` at a throwaway
DB). If its helpers cannot set `primary_muscles`, insert the rows with
`sqlite.prepare(...)` directly. Use strength exercise names (the query filters
with `STRENGTH_ONLY()`; a cardio name would be excluded) and dates in a month
no other test in the file uses. Request it with explicit `year` and `month`.

1. One exercise with `["chest","triceps"]` → that day's `primaryMuscles` has
   exactly chest and triceps.
2. The example above (two exercises) → chest, triceps, back; no duplicates.
3. Two exercises sharing a muscle (`["chest","triceps"]` and
   `["chest","shoulders"]`) → chest, triceps, shoulders: each once.
4. Single-muscle exercises only (`["back"]`, `["quads"]`) → back, quads. This
   already works today; it must keep working.
5. An exercise with `primary_muscles` `'[]'`, one with `NULL`, and one with
   malformed text `'{bad'` on the same day as a `["back"]` exercise → 200 and
   `["back"]`. Never a 500.
6. Two workouts on the same date → one entry for the day, `workoutCount` 2,
   muscles merged.
7. `workoutCount` and `totalSets` for cases 1 to 4 are what they were before
   the fix (assert the numbers; warm-up sets are not counted).

Compare muscles as sets (sort both sides); order is not part of the contract.

## Fix

Keep one query and the same response shape. Replace the `GROUP_CONCAT` with
`json_group_array(DISTINCT e.primary_muscles)`, which yields one JSON array
whose items are the stored strings (or `null`). In the handler: parse that
outer array inside a try/catch (failure → `[]`), parse each string item
tolerantly, flatten, keep only strings, de-duplicate with a `Set`. If
`packages/api/src/lib/json-list.ts` exists (spec 05), use `parseStringList`
for the inner items; if it does not, write the try/catch inline. Do not add a
per-day or per-exercise query.

If `json_group_array(DISTINCT ...)` is rejected by the SQLite build in the
test run, select `w.date, e.primary_muscles` rows grouped by
`w.date, e.primary_muscles` in a second single query and merge in JS instead;
say which you did in the commit message.

## Out of scope

- The other fields and the date-range logic of this route (including the
  `-31` end date and the UTC "now" default).
- Any other report; `packages/web` (the response shape does not change).
- Fixing stored data.

## Done when

Tests 1, 2, 3 failed before the fix and all 7 pass after; no
`GROUP_CONCAT(DISTINCT e.primary_muscles)` and no `.split(',')` remain in the
calendar handler; other report tests pass unchanged; check list green.
