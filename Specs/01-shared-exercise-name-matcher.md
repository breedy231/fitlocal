# 01: One shared exercise-name matcher

## Goal

`normalizeExName()` and `fuzzyMatchExercise()` are copied, line for line
(only comments differ), in `packages/api/src/routes/routines.ts` and
`packages/api/src/routes/programs.ts`. Move them into one module with tests so
the next change to matching happens in one place.

## Scope

In:
- New module `packages/api/src/lib/exercise-name-match.ts` exporting both
  functions and the `{ id, name, workouts }` candidate type.
- New `packages/api/src/lib/exercise-name-match.test.ts`.
- Both route files import from it; the local copies are deleted.

Out:
- No behavior change. Not one regex, threshold, or tiebreak changes.
- Don't merge this with `lib/equipment-match.ts` (different job).
- The duplicated "all exercises with workout counts" SQL can move into the
  module too as `loadMatchCandidates(db)` if it's identical in all call
  sites; otherwise leave it.

## Behavior the tests must pin down (write these first, against the current code)

- Parentheticals stripped: `"Bench Press (Barbell)"` normalizes like `"bench press"`.
- Leading equipment words stripped: `"Dumbbell Curl"` → `"curl"`.
- Plurals: `"Squats"` → `"squat"`, `"Lateral Raises"` → `"lateral raise"`.
- Exact normalized match wins; ties go to the exercise with more `workouts`.
- Word-overlap fallback: score ≥ 0.5 matches, below doesn't; words of ≤ 2
  chars are ignored; equal scores go to more `workouts`.
- Empty / all-stripped name → `null`.

## Done when

- `grep -rn "function normalizeExName\|function fuzzyMatchExercise" packages/`
  finds only the new module.
- New tests pass, all existing tests pass unchanged, check list green.
