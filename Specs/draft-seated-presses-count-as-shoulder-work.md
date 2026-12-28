# Draft: seated and standing free-weight presses count as shoulder work

**Question for Brendan:** should seated and standing dumbbell or barbell presses count as shoulder work instead of
chest? It changes muscle reports and recovery for past workouts, and generated workouts may use them in a shoulder
slot. Recommendation: yes. Spec 99 already treats them as overhead presses for injuries.


No dependencies. Edits `packages/api/src/lib/recovery.ts`, `lib/injury.ts`,
`lib/progression.ts` and their tests. Follows spec 99 (injury rules).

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
4. Keep the two safety behaviours that depend on today's mapping:
   - `lib/injury.ts`: an injury rule that avoids the `chest` muscle still removes
     these names, as it does today. This change must not loosen an injury rule.
   - `estimateWeightForNewExercise` (`lib/progression.ts`): a logged set of one of
     these names is used only when the new exercise's name also matches the two
     patterns. Without this, a user whose only shoulder history is a barbell press
     gets most of that weight suggested for a first-time lateral raise or Arnold
     press.
5. Remove the `NIGHT_TODOS.md` line about
   `getMusclesForExercise('Seated Dumbbell Press')`.

This is computed when read, so reports and recovery change for past workouts
too, and generated workouts may offer these presses for a shoulder slot instead
of a chest slot. No stored data changes. Say this in the commit message.

## Tests

Removed from chest and added to shoulders (fail before): the three names above
and "Barbell Seated Press". The names in scope 3 return what they return today.

Guards for scope 4 (pass before; must still pass): a chest-only injury rule
removes "Seated Dumbbell Press"; with only "Standing Barbell Press" history, a
first-time "Lateral Raise" and "Arnold Press" get no estimated weight.

Out of scope: other muscle rules, stored exercise muscle tags, other injury rules,
other estimate rules.

## Done when

New tests fail before and pass after; build, API and web tests and lint pass.
