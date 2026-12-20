# 71: Workout effort rating and set duration, distance, resistance are range checked

No dependencies. Same kind of fix as spec 44 (reps), for the other numeric fields.

## Goal

Three set fields and the workout effort rating accept any number, so one bad
write is stored and then used in maths:
- `effortRating` (`routes/workouts.ts:77`, in `updateWorkoutBody`) is only
  `integer`. The effort buttons on the log page are 1 to 10
  (`lib/workout/WorkoutSummary.svelte`). `GET /training-load` multiplies each
  day's volume by `effort / 5` (`routes/recovery.ts:~100`), so `effortRating: 99`
  makes that day's load 20 times too big and `-3` makes it negative.
- `durationSeconds`, `distanceMeters`, `resistance` (`routes/sets.ts:18-20`,
  `setFields`, used by POST /sets and PUT/PATCH /sets/:id) are only `number`, so
  a negative value is stored.

## Scope

In:
1. `effortRating`: `{ type: ['integer', 'null'], minimum: 1, maximum: 10 }`.
   `null` stays allowed (it clears the rating).
2. `durationSeconds`, `distanceMeters`, `resistance`: add `minimum: 0` (zero and
   null stay valid).
Leave `weightKg` (negative means assisted), `rpe`, `multiplier` and `reps`
alone. Do not touch the Apple Health, Fitbod or Obsidian import paths or
`lib/backlog.ts`.

Tests (extend `routes/sets.test.ts` and `routes/workouts.write.test.ts`, or the
closest existing files; reuse their setup):
- `PATCH /workouts/:id` with `effortRating` of 0, 11, -3 and 5.5 is 400 and the
  stored value is unchanged; 1, 10 and null are 200 (PUT too, one case).
- `POST /sets` and `PATCH /sets/:id` with a negative `durationSeconds`,
  `distanceMeters` or `resistance` is 400 and no row is written or changed; 0,
  a positive value and null are accepted.
- One regression test that a normal cardio set (duration 1800, distance 5000,
  resistance 6) still saves and reads back unchanged.

Out: any cleanup of rows already stored, the web.

## Done when

API tests, build, lint pass.
