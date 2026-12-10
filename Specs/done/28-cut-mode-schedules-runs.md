# 28: Cut mode puts running back in the workout (up to 3 runs a week)

## Goal

In lean-out the generator only picks low-impact cardio
(`generator.ts:474-475`, `HIGH_IMPACT_CARDIO_PATTERN`). On a cut Brendan wants
to run: running burns the most and makes the deficit easier. Target: **3 runs
a week**. Needs spec 26 (`goal` on the training-mode status).

## Scope

In:
- `packages/api/src/routes/generate.ts`: pass the goal from
  `getTrainingMode(db, today)` into the generator options (e.g. `goal`), for
  both `generateWorkout` and `generateFromProgram`.
- `packages/api/src/lib/generator.ts`: when `mode === 'leanout'` and
  `goal === 'cut'`:
  - Count **runs this week**: distinct dates from Monday of this week
    (`mondayOf(today)`, America/Chicago) through today with at least one
    completed set of an exercise whose name matches
    `HIGH_IMPACT_CARDIO_PATTERN` (covers "Running" and "Running - Treadmill",
    the names Apple workout imports map to in `apple-activity.ts`). Today's run
    counts. One query, not one per exercise.
  - If runs this week < `CUT_RUNS_PER_WEEK = 3` (shared constant): the cardio
    pool is the **running** exercises from `scoredCardio` (any that match the
    pattern) when the location has one; otherwise fall back to the lean-out
    low-impact pool.
  - If runs this week >= 3: lean-out low-impact pool, as today.
  - Cardio count stays 1 (do not use the legacy cut's 2).
  - Add `runsThisWeek` and `runsTarget` to the generated workout payload
    (optional fields, only set in cut mode) for spec 29's UI.
- The `goal === 'leanout'` and `'normal'`/legacy-cut paths must not change.

Out: the web app, run pace/distance prescriptions, Apple import code.

## Behavior (gym profile has "Running - Treadmill" and "Stationary Bike")

| goal | runs Mon..today | cardio picked |
|---|---|---|
| cut | 0 | Running - Treadmill |
| cut | 2 | Running - Treadmill |
| cut | 3 | Stationary Bike (low impact) |
| cut | 0, profile has no running exercise | low-impact pick, as lean-out |
| leanout | 0 | low-impact (unchanged) |
| cut | a run logged last Sunday only | counts 0 (new week starts Monday) |
| cut | a run today already finished | counts toward 3 |

## Done when

- Generator tests for every row with `createTestDb()` (seed exercises + sets).
- Existing lean-out and legacy-cut generator tests unchanged and passing.
- Build, API tests, web tests, lint pass.
- Move this file to `Specs/done/`.
