# a04: Obsidian import stops turning effort and time lines into exercises

Step 1 of 2 of the import project. Edits `packages/shared/src/obsidian-import.ts`
and `packages/api/src/lib/obsidian-import.test.ts`.

## Goal

Text that FitLocal itself writes imports without creating junk exercises.
Importing creates any unknown name as a real exercise, so each misread line stays
in the catalog.

## Today (reproduced with `parseObsidianWorkout`)

`scripts/daily-briefing.py` (`render_exercise_obsidian`, `format_duration`) writes
these lines, and each becomes an exercise with no sets:

- `1-2 reps in reserve`
- `3-4 reps in reserve (first time back on this lift)`
- `2-3 reps in reserve (rebuild, week 2 back)`
- `12:30` (a cardio time that is not whole minutes)

Also `3 sets x 8 reps x -50 lbs` (assisted machine; negative weights are valid) and
a bare `12 reps` become exercise names. There is no upload button for this route in
the web app; it is `POST /import/obsidian`.

## Scope

1. Effort lines: accept a range (`1-2`, also with an en dash) before "reps in
   reserve" or "RIR", with any trailing text. Use the first number.
2. `M:SS` alone on a line is a duration of `M + SS/60` minutes, handled like the
   `mins` line (it joins a distance-only set).
3. Weights in the working-set and single-set patterns may start with `-`.
4. `N reps` alone on a line is one set with no weight.
5. A line that is only `?` (the briefing's unknown duration) is ignored.
6. Remove nothing from the database; past imports stay as they are.

## Tests

One test per case above (each fails before), including an assisted exercise whose
sets keep the negative weight. A name that contains digits and a colon or dash
inside other words (for example "Test 90-90 Hold") is still an exercise name.
Existing tests pass unchanged.

Out of scope: the briefing script, a `sec` unit, the Fitbod importer.

## Done when

New tests fail before and pass after; `npm run build -w packages/shared`, build,
API and web tests and lint pass.
