# a08: Seated and standing free-weight presses count as shoulder work

No dependencies. Edits `packages/api/src/lib/recovery.ts` and
`lib/recovery.test.ts`. Follows spec 99 (injury rules).

## Goal

Recovery, muscle volume and the heatmap put these presses on shoulders, not chest.

## Today (reproduced with `getMusclesForExercise`)

`Seated Dumbbell Press` and `Standing Barbell Press` return `['chest']`.
`Dumbbell Seated Press` returns `[]`.

## Scope

1. Shoulders also match `seated|standing` + `dumbbell|barbell|kettlebell` +
   `press`, and `dumbbell|barbell|kettlebell` + `seated|standing` + `press`, with
   only spaces or hyphens between, `press` as a whole word (the two patterns in
   `lib/injury.ts`).
2. Chest must not match those names.
3. Unchanged: "Dumbbell Press", "Incline Dumbbell Press", "Machine Seated Press",
   "Dumbbell Bench Press", "Seated Cable Press".
4. Remove the `NIGHT_TODOS.md` line about
   `getMusclesForExercise('Seated Dumbbell Press')`.

This is computed when read, so reports change for past workouts too. No stored
data changes.

## Tests

Removed from chest and added to shoulders (fail before): the three names above
and "Barbell Seated Press". The names in scope 3 return what they return today.

Out of scope: other muscle rules, stored exercise muscle tags, injury rules.

## Done when

New tests fail before and pass after; build, API and web tests and lint pass.
