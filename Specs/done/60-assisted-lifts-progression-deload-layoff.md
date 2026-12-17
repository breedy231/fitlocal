# 60: Progression, deload and layoff for a negative weight add assistance back

Assisted lifts series, spec 5 of 6 (56 to 61). No dependencies on the others.

## Goal

Brendan's decision (2026-12-15), rule 3: for an assisted lift (negative
`weight_kg`), a deload adds assistance back (more negative), and a return-from-
layoff drop does the same. Today (pinned in `lib/negative-weight.progression.test.ts`):
- `deloadWeightKg(-9)` returns 0, so a deload of an assisted lift drops all the
  help at once (the opposite of easier).
- `layoffResult` in `lib/progression.ts` returns null unless `lastWeight > 0`, so
  a long layoff does nothing to an assisted lift.
- A bodyweight-class lift (`Assisted Pull-Up`) that tops its rep range gets
  `weightKg: 0` in the 'up' result (two places: `computeProgression` and
  `computeProgressionBatch`), which also drops all the help at once.
Progress on the weight side already works with the sign: `progressWeightKg(-9, 1)`
gives about -7.94 kg (less help, on the 2.5 lb grid); leave it alone.

## Scope

In, `packages/shared/src/units.ts`:
- `deloadWeightKg(lastKg, factor = 0.9)`: when `lastKg < 0`, return
  `-progressWeightKg(m, m / factor - m)` where `m = -lastKg`. That is more help,
  on the 2.5 lb plate grid, and always at least one grid step more. For
  `lastKg === 0` (and anything not below 0) behave exactly as today (returns 0
  when `!(lastKg > 0)`). Update the doc comment: "for a negative (assisted) weight
  a deload means more assistance".
- Rebuild shared (`npm run build -w packages/shared`).

In, `packages/api/src/lib/progression.ts`:
- `layoffResult`: the guard `classification === 'cardio' || !(lastWeight > 0)`
  becomes `classification === 'cardio' || lastWeight === 0`. The weight is
  `deloadWeightKg(lastWeight, factor)` when `lastWeight < 0` (any exercise name),
  else exactly the current expression (the `ASSISTED` name branch for a
  positive counterweight machine is unchanged). Update the comment above
  `ASSISTED`: positive counterweight machines divide by the factor; a negative
  weight is handled by `deloadWeightKg` itself.
- The 'deload' branches of `computeProgression` and `computeProgressionBatch`
  already call `deloadWeightKg(lastWeight)`: no change there, they inherit the fix.
- The bodyweight 'up' result in both functions: `weightKg: 0` becomes
  `weightKg: lastWeight < 0 ? lastWeight : 0`. The reps still go up the same
  way. (A positive `lastWeight` still resets to 0 as today; do not widen this.)
- `estimateWeightForNewExercise`, `recentWeightIncreaseIds` and the
  `weight_kg > 0` filters are not part of this spec (58, 59).

Tests:
- `lib/units.test.ts`: `deloadWeightKg(-9)` is about -10.2058 (22.5 lb on the
  grid) and `< -9`; `deloadWeightKg(-14)` is about -15.8758 (35 lb); with
  `factor` 0.8 and 0.7, `-9` gives about -11.34 and -12.47; `deloadWeightKg(0)` is
  0; positive inputs give the same results as before (reuse the existing cases
  or add `deloadWeightKg(100, 0.9)`).
- `lib/negative-weight.progression.test.ts` (history -18, -14, -9; fix the
  "(surprising)" names and comments):
  - the deload test: with 5 reps the result is 'deload' and `weightKg` is
    `deloadWeightKg(-9)` (about -10.2 kg), below -9, not 0.
  - the layoff test: one session 50 days stale at -9 now gives directive
    'deload', `layoffDays` 50, `weightKg` `deloadWeightKg(-9, 0.8)` (about
    -11.34 kg), from both `computeProgression` and `computeProgressionBatch`
    (use the fixed `now` the layoff tests in `progression.test.ts` use). Add
    20 days stale: no layoff fields, holds -9.
  - the bodyweight 'up' test: `Assisted Pull-Up` with 15 reps: `directive: 'up'`,
    `weightKg: -9`, `reps: 16`; same from the batch function.
- `lib/progression.test.ts`: the existing "assisted machines get MORE
  counterweight" test (positive 30 kg) passes unchanged.

Out: stepping the assistance down on an 'up' for a bodyweight-class lift (today
those lifts add reps; changing that is a separate product choice), the generator
(it takes `weightKg` and `heldWeightKg` as given), any change to the positive
counterweight convention for lifts named "Assisted".

## Done when

Tests, build, lint and svelte-check pass.
