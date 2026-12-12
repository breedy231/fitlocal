# 44: Set writes reject negative reps

## Goal

The write schemas accept any integer for `reps`, so `reps: -5` is stored.
Negative reps are never valid. This spec covers reps only. Negative weights
are a separate question (assisted lifts), see `draft-negative-weight.md`.
Do not touch `weightKg`.

## Scope

In: add `minimum: 0` to the `reps` property in these schemas:
- `packages/api/src/routes/sets.ts:13`, `setFields` (used by POST /sets and
  PATCH/PUT /sets/:id);
- `packages/api/src/routes/workouts.ts`: the sets item in `startWorkoutBody`
  (~line 56), the sets item in `addWorkoutExerciseBody` (~line 101) and
  `createSetForExerciseBody` (~line 135).
  `lib/backlog.ts:63` already has `minimum: 0`; do not change it.
- Keep `null` allowed where it is allowed today (the client sends null to
  clear a value). Zero stays valid.
- Tests (extend `routes/sets.test.ts` and `routes/workouts.write.test.ts`, or
  the closest existing files): each of the four write paths returns 400 with
  the standard validation body for `reps: -1`, and still accepts `0`, `8`, and
  `null` where null was allowed. No row is written on a 400.
- Fractional reps still return 400 (already `integer`); add one case so it
  stays that way.

Out: weights, rpe, durations, distances, resistance, the import routes
(Fitbod, Obsidian, Apple Health), and any cleanup of existing rows. The
nightly agent has no database; do not write a migration.

## Done when

New tests fail before the change and pass after; all API tests, build and lint
pass.
