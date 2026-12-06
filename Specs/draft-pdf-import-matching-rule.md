# Draft: should PDF import match exercises the same way JSON import does?

Not ready. Needs a decision. Depends on PR #143 and is easier after spec 11.

## What differs today

`POST /programs/import-json`, `POST /routines` and routine JSON import all use
`fuzzyMatchExercise(name, candidates)` directly. `POST /programs/import-pdf`
(`packages/api/src/routes/programs.ts`) wraps it in its own rule. The results
differ in two cases:

1. **Never-logged exercises.** PDF import links to an exercise with no workout
   history only when the name is an exact (case-insensitive) match. A close
   name such as "Incline DB Press" vs a never-logged "Incline Dumbbell Press"
   stays unlinked. JSON import links it.
2. **Exact spelling vs most history.** For "Barbell Bench Press" when both
   "Barbell Bench Press" (3 workouts) and "Bench Press" (50 workouts) exist,
   PDF import picks the exact spelling; JSON import picks the one with more
   history (both normalize to "bench press").

## Needs from Brendan

Pick one:
1. Leave the PDF rule as it is (spec 11 pins it with tests; nothing more to do).
2. Make PDF import use plain `fuzzyMatchExercise`, same as everything else.
   Then cases 1 and 2 above change to the JSON behaviour.

## Change either way

- Option 1: none. Delete this draft.
- Option 2: in `programs.ts`, `const match = fuzzyMatchExercise(pEx.name, allExercises);`
  and delete `matchForPdfImport` and its tests. About 10 lines plus tests for
  the two cases above. Programs already imported are not re-linked.
