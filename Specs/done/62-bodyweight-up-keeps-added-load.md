# 62: A bodyweight "up" keeps the load on a weighted pull-up or dip

No dependencies. Follow-up to spec 60, which kept a negative (assisted) weight
on this path and left a positive one alone.

## Goal

For a bodyweight-class lift (name matches pull-up, dip, chin-up, push-up,
plank and so on) the progression gets its "up" by adding reps, never weight
(`repRange.jump` is 0). The code in that branch returns
`weightKg: lastWeight < 0 ? lastWeight : 0`. So a lifter doing weighted dips
at +20 kg who hits the top of the rep range twice is told to do the next
session at 0 kg: the added load is silently dropped. The "hold" branch right
below keeps `lastWeight`, so the two branches disagree. The rule: an "up" by
reps keeps whatever weight the last session used (positive, zero or negative).

## Scope

In, `packages/api/src/lib/progression.ts` (the same bug is in two places;
fix both):
1. `computeProgression`, the block `if (classification === 'bodyweight' && hitCount >= 2)`
   (about line 263): `weightKg: lastWeight`. Update the comment to say the load
   is held while reps go up.
2. `computeProgressionBatch`, the same block (about line 468): same change.

Check `heldWeightKg` is not needed on these results (the existing code does not
set it for this branch; leave that as it is).

Also in `packages/api/src/routes/negative-weight.writes.test.ts`, the header
comment (lines 1-6) still describes a "(surprising)" test-name convention that
no longer exists in that file or in the progression tests. Remove that
sentence and the pointer to NIGHT_TODOS.md. Comment only.

Tests (`lib/progression.test.ts`, API, Vitest; use that file's existing
`ctx.seedExercise` / `ctx.seedSessions` helpers):
- Weighted dip: `seedExercise('Dip')`, two sessions (1 and 7 days ago) of two
  sets of 15 reps at 20 kg. `computeProgression` gives `directive: 'up'`,
  `weightKg` 20, `reps` greater than 15.
- The same through `computeProgressionBatch` (compare against the single call).
- Unweighted pull-up (0 kg): unchanged, `weightKg` 0 (the existing test).
- Assisted pull-up (-9 kg, the case spec 60 covers): `weightKg` -9, unchanged.
- Update the comment on the existing test "no weight change for bodyweight".

Out: the weight jump for bodyweight lifts (stays 0), classification regexes,
deload/layoff paths, the web.

## Done when

API tests, build, lint pass. (No `.svelte` file is touched, so svelte-check is
not needed.)
