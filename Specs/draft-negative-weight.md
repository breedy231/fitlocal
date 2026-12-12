# Draft: should a set weight be allowed to go below zero?

QUESTION FOR BRENDAN: has any real set ever been stored with a negative
`weight_kg` (for example an assisted pull-up or dip entered as -40 lb)? Or do
assisted lifts always store the counterweight as a positive number? The
progression tests treat it as positive ("assisted machines get MORE
counterweight after a layoff"), but nothing in the code enforces it. Check
prod with: `SELECT COUNT(*) FROM sets WHERE weight_kg < 0;`

The night agent has no database, so it cannot answer this.

## Proposed spec, if the answer is "no negatives exist"

Same as spec 44 but for `weightKg`: add `minimum: 0` to `weightKg` in
`routes/sets.ts` `setFields`, and to the sets items in `routes/workouts.ts`
(`startWorkoutBody`, `addWorkoutExerciseBody`, `createSetForExerciseBody`).
`null` stays allowed, zero stays valid, tests for each write path. No data
migration.

## If the answer is "yes, negatives exist"

Do not add the rule. Instead decide how assisted lifts are meant to be stored
first; the e1RM, volume and PR math (`s.reps * s.weight_kg * s.multiplier`,
`MAX(s.weight_kg)`) all assume a positive weight.
