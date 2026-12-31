# a14: The assistant reads cardio and bodyweight sets correctly

No dependencies. Edits `packages/api/src/lib/assistant/context.ts`,
`lib/assistant/tools.ts` and `lib/assistant/tools.test.ts`.

## Goal

The assistant is told "30 min" for a 30 minute walk, not "30 x 0 lbs".

## Today (read in the code)

Cardio is stored as one set with `reps` = minutes and `weight_kg` = 0
(`startExercisesFromPlan` in the web app) or null (imports). Both
`assembleContext` (context.ts) and `getExerciseHistory` (tools.ts) print any set
with a non-null weight and reps as `<reps> x <lbs> lbs`, so the model reads cardio
minutes as repetitions. A bodyweight set reads `12 x 0 lbs`.

Also in tools.ts: `logBodyWeight` accepts any positive number. A tiny one (0.001)
rounds to 0 kg, `saveHealthDay` drops it, and the reply still says "Logged body
weight".

## Scope

1. One helper in `lib/assistant/` that turns a set row and its exercise name into
   text, used by both places:
   - cardio (`CARDIO_PATTERN` from `fitlocal-shared`): minutes from `reps` when
     above 0, else from `duration_seconds` / 60 (rounded) when that is above 0.
     `reps` must win: it is the cardio minutes field (`lib/cardio-minutes.ts`), and
     the log page and History edit change only `reps`, so `duration_seconds` can be
     out of date. Add `, <n> mi` when `distance_meters` is above 0. Never print a
     weight (old cardio rows hold a distance in `weight_kg`). With neither minutes
     nor distance, omit the set (and, in the history tool, a date left with no
     sets).
   - otherwise, weight above or below 0 with reps: `<reps> x <lbs> lbs` (a negative,
     assisted weight is printed as stored).
   - otherwise, reps with weight 0 or null: `<reps> reps`.
   - otherwise the current duration and distance text.
2. `getExerciseHistory` must select `distance_meters` too.
3. `logBodyWeight`: if the rounded kg is 0 or less, return the existing
   "positive weight" error and write nothing.

Read only except the weigh-in, which changes only as item 3 says.

## Tests

In `tools.test.ts`, for both the history tool and `assembleContext`:

- A cardio set (reps 30, weight 0) reads "30 min" (fails before).
- A cardio set with reps 25 and `duration_seconds` 1800 reads "25 min".
- A cardio set with null reps and `duration_seconds` 1800 reads "30 min".
- A cardio set with a distance includes miles. A cardio row with a non-zero
  `weight_kg` prints no "lbs".
- A bodyweight set (reps 12, weight 0) reads "12 reps" (fails before).
- A weighted set and a negative-weight set read as before.
- `log_body_weight` with 0.001 returns an error and leaves the health table as it
  was (fails before).

## Done when

New tests fail before and pass after; the check list in `NIGHT_SHIFT.md` passes.
