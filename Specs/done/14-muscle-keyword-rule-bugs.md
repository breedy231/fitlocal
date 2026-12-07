# 14: Fix the misfires in the exercise-name muscle rule

## Goal

`MUSCLE_KEYWORDS` in `packages/api/src/lib/recovery.ts` maps an exercise NAME
to muscles (`getMusclesForExercise`). Several patterns match substrings they
should not, so a few exercises are filed under the wrong muscle. Pin the
correct answers with a table test, then fix the five patterns.

**This changes generator behaviour, on purpose.** `getMusclesForExercise` is
what decides which exercises the workout generator may pick for a muscle, which
swap alternatives are offered, the recovery percentages, the muscle-distribution
report, the volume heatmap and the assistant's substitute tool. After this
change the 13 exercises listed under "Blast radius" move to a different muscle
(or to none) in all of those. Nothing else may change.

## The bugs (read `MUSCLE_KEYWORDS` first)

1. `biceps` has `(?<!leg\s)curl`, and `hamstrings` has `hamstring.?curl`.
   "Lying Hamstring**s** Curl" misses the hamstrings pattern (the `s` and the
   space are two characters, `.?` allows one) and hits the biceps one. A leg
   curl is offered as a biceps exercise on pull day.
2. `back` has a bare `row`, which matches inside "Th**row**".
3. `back` has `lat\b`, which matches the end of "F**lat**".
4. `chest` has a bare `fly`, which matches reverse / back / rear-delt flies
   (rear-delt work), and a bare `crossover`, which matches leg-crossover
   movements.
5. `chest` has `(?:machine|cable|dumbbell|barbell)\s+press`, which matches
   "Arnold Dumbbell Press" (an overhead shoulder press). `shoulders` has no
   pattern for an Arnold press at all.
6. `chest` has a bare `bench`, which matches "Bench Dip" (a triceps exercise).
7. `biceps` has `ez.?bar`, which matches "EZ-Bar Overhead Tricep Extension" and
   would match an EZ-bar skullcrusher. Every EZ-bar curl already matches `curl`.

## Scope

In:
- `packages/api/src/lib/recovery.ts`: the `chest`, `shoulders`, `back`,
  `biceps` and `hamstrings` entries of `MUSCLE_KEYWORDS`. Nothing else in the
  file.
- `packages/api/src/lib/recovery.test.ts`: the new table test.

Out (do not touch):
- `triceps`, `quads`, `glutes`, `calves`, `core` patterns.
- The order of keys in `MUSCLE_KEYWORDS` (the first match is treated as the
  primary muscle in places; reordering changes more than this spec lists).
- `packages/shared/src/workoutTheme.ts`, `web/src/lib/workout/workout-summary.ts`
  (its own PUSH/PULL/LEGS keywords), `scripts/muscle-backfill/*`.
- "Upright Row" matching both shoulders and back, "Good Morning" matching back,
  "Close-Grip Bench Press" matching chest only: judgement calls, not bugs.
- Whether stretches / foam-rolling names should be excluded from the rule
  ("Foam Roll Glutes" matches glutes today). Add one line about it to
  `NIGHT_TODOS.md`; do not change it.

## Tests first (they must fail before the fix)

Add one `describe('getMusclesForExercise: name → muscles table', …)` to
`recovery.test.ts` with `it.each` over the two tables below, asserting the
**exact array** with `toEqual` (order matters). Run it before touching
`recovery.ts`: every row of table A must fail and every row of table B must
pass. If a table B row fails before the fix, the expectation here is wrong:
stop, leave the code alone, and write it up in `NIGHT_TODOS.md`.

`getMusclesForExercise` caches by name in a module-level `Map`. That is fine
here: each name is asked for once per run.

### Table A: changes (wrong today)

| Name | Today | Expected |
|---|---|---|
| Lying Hamstrings Curl | `['biceps']` | `['hamstrings']` |
| Seated Hamstring Curl | `['biceps','hamstrings']` | `['hamstrings']` |
| TRX Hip Throw | `['back']` | `[]` |
| Medicine Ball Throw | `['back']` | `[]` |
| Dumbbell Flat Bench Press | `['chest','back']` | `['chest']` |
| Flat Dumbbell Fly | `['chest','back']` | `['chest']` |
| Dumbbell Back Fly | `['chest']` | `['shoulders']` |
| Dumbbell Bent Over Reverse Fly | `['chest']` | `['shoulders']` |
| Mini Loop Band Reverse Fly | `['chest']` | `['shoulders']` |
| Handle Band Rear Deltoid Fly | `['chest','shoulders']` | `['shoulders']` |
| Rear Delt Fly | `['chest','shoulders']` | `['shoulders']` |
| Scissor Crossover Kick | `['chest']` | `[]` |
| Reverse Leg Crossover | `['chest']` | `[]` |
| Crossover Standing Forward Bend | `['chest']` | `[]` |
| Arnold Dumbbell Press | `['chest']` | `['shoulders']` |
| Standing Arnold Press | `[]` | `['shoulders']` |
| Bench Dip | `['chest','triceps']` | `['triceps']` |
| EZ-Bar Overhead Tricep Extension | `['triceps','biceps']` | `['triceps']` |
| EZ-Bar Skullcrusher | `['triceps','biceps']` | `['triceps']` |

### Table B: must NOT change

| Name | Expected (today and after) |
|---|---|
| Barbell Bench Press | `['chest']` |
| Dumbbell Incline Bench Press | `['chest']` |
| Dumbbell Fly | `['chest']` |
| Machine Fly | `['chest']` |
| TRX Chest Fly | `['chest']` |
| Cable Crossover | `['chest']` |
| Cable Crossover Fly | `['chest']` |
| Single Arm Cable Press | `['chest']` |
| Hammerstrength Chest Press | `['chest']` |
| Dumbbell Shoulder Press | `['shoulders']` |
| Dumbbell Rear Delt Raise | `['shoulders']` |
| Cable Face Pull | `['shoulders']` |
| Dumbbell Upright Row | `['shoulders','back']` |
| Lat Pulldown | `['back']` |
| Single Arm Lat Pulldown | `['back']` |
| Bent Over Barbell Row | `['back']` |
| Gorilla Rows | `['back']` |
| TRX Row | `['back']` |
| Rowing | `['back']` |
| Rowing Machine | `['back']` |
| Foam Roll Lats | `[]` |
| Dumbbell Lateral Raise | `['shoulders']` |
| Barbell Curl | `['biceps']` |
| EZ-Bar Curl | `['biceps']` |
| Close-Grip EZ-Bar Curl | `['biceps']` |
| Incline EZ-Bar Curl | `['biceps']` |
| Hammer Curls | `['biceps']` |
| Preacher Curl | `['biceps']` |
| Seated Leg Curl | `['hamstrings']` |
| Leg Curl | `['hamstrings']` |
| Romanian Deadlift | `['hamstrings']` |
| Machine Tricep Dip | `['triceps']` |
| Assisted Dip | `['triceps']` |
| Tricep Push Up | `['chest','triceps']` |

## Fix

Replace exactly these five entries (the other five stay byte-for-byte):

```ts
chest: /bench(?!\s+dip)|(?<!\b(?:reverse|back|delt|deltoid)\s)fly|pushup|push.?up|cable.?crossover|pec|chest.?press|(?<!arnold\s)(?:machine|cable|dumbbell|barbell)\s+press(?!\s+(?:leg|shoulder|calf|hip))/i,
shoulders: /shoulder.?press|lateral.?raise|front.?raise|face.?pull|rear.?delt|reverse.?fly|back.?fly|arnold|upright.?row|ohp|military/i,
back: /\brow(?!.*upright)|pulldown|pull.?up|\blat\b|good.?morning|chin.?up/i,
biceps: /(?<!leg\s)(?<!hamstrings?\s)curl|hammer(?!\s*strength)|preacher/i,
hamstrings: /deadlift|hamstrings?.?curl|leg.?curl|rdl|romanian|stiff.?leg/i,
```

Notes:
- `\brow` keeps "Row", "Rows" and "Rowing"; it only drops "row" inside a word.
- Use `\blat\b`, not `\blats?\b`: the plural would newly match "Foam Roll Lats"
  (table B pins that it stays `[]`).
- These regexes were tried against the current tree: with them, every existing
  test in `packages/api` still passed, and no name in the demo seed catalogue
  (`scripts/seed-data/exercises.json`) changed.

If a table row still fails with these exact patterns, do not invent a different
pattern to force it: mark that row `it.fails` with a one-line comment and add a
line to `NIGHT_TODOS.md`.

## Blast radius (for the morning review)

Of the 381 exercise names in the real catalogue
(`scripts/muscle-backfill/names.json`), exactly these 13 change. Verify it:
write a throwaway loop in the test (or a scratch script you do not commit) that
runs every name in `names.json` through the old and new patterns, and confirm
the set of changed names equals this list. If it does not, stop and write up
the difference in `NIGHT_TODOS.md` instead of committing.

| Exercise | Before | After | What the user sees |
|---|---|---|---|
| Lying Hamstrings Curl | biceps | hamstrings | Stops being picked as a biceps exercise on pull / upper days; becomes a hamstrings option on legs / lower days. Its sets move from biceps to hamstrings in recovery and reports. |
| Arnold Dumbbell Press | chest | shoulders | Chest → shoulders for generation, swaps, recovery, reports. |
| Standing Arnold Press | (none) | shoulders | Becomes eligible as a shoulders exercise (push, pull, upper days). |
| Dumbbell Back Fly | chest | shoulders | Chest → shoulders. |
| Dumbbell Bent Over Reverse Fly | chest | shoulders | Chest → shoulders. |
| Mini Loop Band Reverse Fly | chest | shoulders | Chest → shoulders. |
| Handle Band Rear Deltoid Fly | chest, shoulders | shoulders | No longer a chest option. |
| Bench Dip | chest, triceps | triceps | No longer a chest option; its sets stop counting toward chest. |
| EZ-Bar Overhead Tricep Extension | triceps, biceps | triceps | No longer a biceps option; its sets stop counting toward biceps. |
| TRX Hip Throw | back | (none) | No longer generated or offered as a back exercise. |
| Scissor Crossover Kick | chest | (none) | No longer a chest option. |
| Reverse Leg Crossover | chest | (none) | No longer a chest option. |
| Crossover Standing Forward Bend | chest | (none) | A stretch; no longer a chest option. |

Because recovery and the reports re-bucket every past set by name, the
historical chest / biceps / back / shoulders / hamstrings numbers shift
slightly the moment this deploys. That is expected.

`scripts/muscle-backfill/mapping.json` must not change: every one of these 13
names is either pinned in `overrides.json` or left empty on purpose. The test
`packages/api/src/lib/muscle-backfill.test.ts` checks that; if it fails, run
`npx tsx scripts/muscle-backfill/build-mapping.ts` (offline) and include the
`mapping.json` diff in the commit, with a line in the commit body saying why.

## Done when

- Table A rows failed before the fix and pass after; table B rows pass before
  and after.
- The changed-names check over `names.json` gives exactly the 13 names above.
- `git diff --stat` shows only `recovery.ts`, `recovery.test.ts`, and
  `NIGHT_TODOS.md` (plus `mapping.json` only in the case described above).
- Check list green.
