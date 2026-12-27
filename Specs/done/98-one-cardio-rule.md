# 98: Progression and the program's cardio count use the shared cardio rule

No dependencies. Edits `packages/api/src/lib/progression.ts`,
`packages/api/src/routes/programs.ts`, their tests, and one paragraph of
`CLAUDE.md`.

## Goal

A run, bike ride or hike counts as cardio everywhere. `CLAUDE.md` names these two
as old classifiers that disagree with `CARDIO_PATTERN`.

## Today (reproduced)

One ticked set of each this week, with a plan of 3 cardio sessions:

| Exercise | `computeProgression` | cardio done this week |
|---|---|---|
| Treadmill Walk Test | cardio, 1 x 1 | 1 |
| Running | accessory, 3 x 12 | 0 |
| Stationary Bike | accessory, 3 x 12 | 0 |
| Stair Stepper | accessory, 3 x 12 | 0 |
| Hiking | accessory, 3 x 12 | 0 |
| Swimming | accessory, 3 x 12 | 1 |

So a run does not move the program's cardio count, and a program that lists
"Running" gets a strength suggestion for it.

## Scope

1. `progression.ts`: delete the local `CARDIO` and use `CARDIO_PATTERN` from
   `fitlocal-shared` in `classifyExercise`. (I tried this on the current commit:
   the existing API tests pass.)
2. `programs.ts`, `GET /programs/active`: replace the `GLOB` list. Select the
   distinct workout id and exercise name for performed exercises since Monday,
   keep names that match `CARDIO_PATTERN`, and count distinct workouts. Two
   cardio exercises in one workout still count once.
3. The old list also matched any name containing "cardio". Keep that here with a
   second check, `/\bcardio\b/i`, next to the shared one, with a comment: an
   imported program may call its exercise just "Cardio". Do not change
   `CARDIO_PATTERN`.
4. `CLAUDE.md`, "Cardio classification": remove the sentence that lists the
   classifiers that disagree. The replace route in `generate.ts` already
   uses `CARDIO_PATTERN`, so its mention is out of date. Keep the rest of the paragraph.

## Tests

- `lib/progression.test.ts`: the six names are `cardio`; "Bicycle Crunch",
  "Walking Lunge", "Mountain Climber" and "Barbell Row" are not.
- `routes/programs.active.test.ts`: a Running workout and a Stationary Bike
  workout count 2 (fails before: 0); one workout with both counts 1; "Cardio"
  still counts; "Cable Crunch" does not.
- `GET /programs/active` for a day that lists "Running" gives `repRange` 1 to 1
  and weight 0.

Out of scope: how the web shows cardio in a program, a cardio target setting.

## Done when

New tests fail before and pass after; build, API and web tests and
lint pass.
