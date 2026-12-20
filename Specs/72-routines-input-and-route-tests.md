# 72: Routines: "0x10 Squat" and a blank name are refused, and the routes get tests

No dependencies.

## Goal

`routes/routines.ts` has tests for create and export only (`routines.create.test.ts`,
`routines.export.test.ts`). Three faults:
1. The line parser takes the set count from the text without a floor. The line
   `0x10 Bench Press` (or `Bench Press 0x10`) stores `targetSets: 0`, and a very
   large count (`999999x5 Squat`) is stored as typed. The import route already
   requires `sets >= 1` (`importRoutineJsonBody`, line ~38).
2. `name` is `minLength: 1` only, so `" "` is accepted and a routine with a blank
   name is created (the import route uses `pattern: '\\S'` and trims).
3. `GET /routines/:id` (line ~97) sets `isEstimate = prog ? false : true`, but
   `computeProgressionBatch` returns a result for every matched exercise, with
   `isEstimate: true` for one that has no history (`lib/progression.ts:430`). So an
   exercise with a guessed starting weight is reported as `isEstimate: false`
   (`GET /programs/active` does it right: `routes/programs.ts:339`). The
   `else if (ex.exerciseId)` branch below it can never run.

## Scope

In `routes/routines.ts`:
1. `POST /routines`: `name` gets `pattern: '\\S'` and is stored trimmed.
2. In the line parser, a set count outside 1 to 20 is a 400 with
   `{ error: 'Sets must be between 1 and 20: "<the line>"' }` for the first bad
   line (nothing is stored). Reps stay free text digits as today.
3. `GET /routines/:id`: `isEstimate` is `prog.isEstimate ?? false` when there is a
   progression result, and `true` when the exercise is unmatched (no id). Delete the
   dead `else if` branch and any import it leaves unused.
4. `GET /routines/:id` and `GET /routines/:id/export`: `/routines/1abc` currently
   answers routine 1 (parseInt). Add `schema: { params: idParams }` to
   `GET /routines/:id` (the export route has it already).
   Behaviour change: a non-numeric id is now a 400 instead of a 404.

Tests (new file `routes/routines.test.ts`; setup as in `routes/routines.create.test.ts`):
- `GET /routines` lists created routines; `GET /routines/:id` returns the routine
  with `exercises` enriched: a matched exercise with history has `suggestedWeightKg`,
  `suggestedReps`, `progression` and `isEstimate: false`; a matched exercise with
  no history but a related lift in the database (so the estimator gives a weight
  above 0; copy the setup from the 'with no match but related history' test in
  `routes/programs.active.test.ts`) has `isEstimate: true` and `progression: 'hold'`; an unmatched name has
  `exerciseId: null`, `suggestedWeightKg: null`, `isEstimate: true`.
- Unknown id is 404; `abc` and `1abc` are 400.
- `DELETE /routines/:id` removes it (204), a second delete is still 204
  (leave that behaviour as it is).
- `POST /routines` with `0x10 Squat`, `Squat 21x5` and a name of `"   "` are 400
  and the table stays empty; `1x10 Squat` and `Squat 20x5` are 201 with the
  parsed sets and reps.

Out: the web routines page, the import-json route, progression maths.

## Done when

API tests, build, lint pass.
