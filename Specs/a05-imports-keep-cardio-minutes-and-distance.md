# a05: Imported cardio keeps its minutes and distance; a bad CSV says why

Step 2 of 2 of the import project, after a04. Edits
`packages/api/src/routes/import.ts`, `lib/obsidian-import-db.ts`, their tests.

## Goal

A cardio session that is imported shows the same numbers as one logged in the app.

## Today (reproduced 1 and 3; 2 read)

The app's convention is that for cardio `reps` holds minutes
(`routes/workout-sessions.ts`, "Cardio convention").

1. A Fitbod row with `Duration(s)` 1800 and `Distance(m)` 5000 stores only
   `duration_seconds`. Distance is dropped, `reps` is null, History shows "0 min".
2. The Obsidian importer stores `durationSeconds` and leaves `reps` null, with the
   same "0 min".
3. A CSV without the `Date` and `Exercise` columns, or with a broken quote, answers
   500 "Internal server error".

## Scope

1. Fitbod: store `distanceMeters` when `Distance(m)` is above 0, and `resistance`
   when `Resistance` is above 0.
2. Both importers: when the exercise name matches `CARDIO_PATTERN` (from
   `fitlocal-shared`) and there is a duration above 0 and no reps, set
   `reps = Math.max(1, Math.round(seconds / 60))`. A plank or other timed non-cardio set keeps
   `reps` null.
3. `/import/fitbod`: a parse error, or a non-empty file whose header lacks `Date`
   or `Exercise`, answers 400 `{ error: "This doesn't look like a Fitbod CSV export" }`
   and writes nothing. Pass `bom: true` to the parser, so a file saved with a
   byte-order mark is not refused for its first column name. A header-only file still imports nothing with 201.

Existing rows do not change, and a re-import still skips days that have a workout.
Response shape is unchanged.

## Tests

Extend `routes/import.fitbod.test.ts` and `lib/obsidian-import.test.ts` with the
three cases (fail before). A `Distance(m)` of 0 stores null. The plank test stays.

Out of scope: the CSV's `multiplier` column (see
`draft-fitbod-multiplier.md`), the date rule (spec 47), backfilling old imports.

## Done when

New tests fail before and pass after; build, API and web tests and lint pass.
