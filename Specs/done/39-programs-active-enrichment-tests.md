# 39: Tests for GET /programs/active enrichment

## Goal

`GET /programs/active` (`packages/api/src/routes/programs.ts`, lines ~263-370)
enriches the current day with progression data, fuzzy-links unlinked
exercises (and writes the link back), estimates weights for unmatched names,
and builds a cardio block. `routes/calendar-rollups.test.ts` (~lines 488-530)
only checks the pointer: which day is current, advance, wrap, 404s. The
enrichment has no test. Tests only.

## Scope

In: new `packages/api/src/routes/programs.active.test.ts`. Schema from
`migrate.ts` on a temp `DATABASE_PATH`, as in `routines.export.test.ts`. Seed
with `sqlite.prepare`. Use `vi.useFakeTimers()` where dates matter; restore in
`afterEach`. Cover:
- an exercise row with `exercise_id` set and some logged history returns
  `progression` (one of up/hold/deload), `suggestedWeightKg`, `suggestedReps`,
  `repRange`, `isEstimate: false`;
- a row with no `exercise_id` whose name fuzzy-matches a catalog exercise:
  the response carries that `exerciseId`, AND `program_exercises.exercise_id`
  is now set in the DB; a second request keeps it;
- a row with no match: `progression` is `null`, `suggestedReps` is the middle
  of the rep range, `suggestedWeightKg` comes from the estimator, and
  `isEstimate` equals `estimated > 0`;
- exercises come back in `display_order`;
- `cardio`: a program with `cardio_plan` `[{week:1,sessions:[20,30]},
  {week:2,sessions:[30,40]}]`, start date 8 days before the frozen "today"
  gives week 2; start 100 days before clamps to the last week; a cardio
  workout this Mon-Sun week counts in `completedThisWeek`, one from last week
  does not, and a workout with only unticked sets does not; no `cardio_plan`
  gives `cardio: null`;
- the day index wraps (`current_day_index` larger than the day count uses the
  modulo day); a program with zero days returns an error status instead of
  crashing (record today's status code in the test; if it is a 500 from a
  crash, apply the rule below).

Out: any change to `programs.ts`. Do not touch the advance/activate tests.

## Rule if a test finds a bug

Do not fix it here. Pin with `it.fails(...)` and log one line in
`NIGHT_TODOS.md`. Suspect: `days[index % days.length]` with `days.length` 0 is
`NaN`; the 500 branch may be unreachable.

## Done when

New file passes, whole API suite, build and lint pass.
