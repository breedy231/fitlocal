# 58: Less assistance is progress: personal records, PR weight, recent increases, weight series

Assisted lifts series, spec 3 of 6 (56 to 61). No dependencies. Spec 61 (web)
relies on this one for the "PR" badge on an assisted set, but is safe to land
first.

## Goal

Brendan's decision (2026-12-15), rule 2: for an assisted lift (negative
`weight_kg`), less assistance is progress and can be a personal record: -9 after
-14 is better. Today four reads keep only `weight_kg > 0` and so never see an
assisted lift, and the weight series reports a wrong number when a session has
a warm-up. With "weight" read as the signed number, "heavier" already means
"less assistance" (-9 > -14), so the fix is to stop dropping negatives, not to
invent a new ordering. Zero stays excluded everywhere (an unweighted set is not
a record).

## Scope

In, all in `packages/api/src`:
- `routes/reports.ts`, `/reports/personal-records`: both `s.weight_kg > 0` and
  the inner `s2.weight_kg > 0` become `<> 0`. Order by `s.weight_kg DESC, e.name ASC`
  (the name makes ties stable). The row for an assisted lift has a negative
  `maxWeightKg` and `estimated1RmKg` 0 (spec 59 keeps 1RM off assisted lifts).
  An exercise with both positive and negative sets reports the positive best.
  Known and accepted: the list is capped at 20 and sorted heaviest first, so
  assisted lifts sort after loaded ones.
- `routes/workouts.ts`, workout detail, the `prRows` query behind `prWeightKg`:
  `s.weight_kg > 0` becomes `<> 0`. The workout-itself exclusion
  (`w.id != ${id}`) stays.
- `lib/progression.ts`, `recentWeightIncreaseIds`: `s.weight_kg > 0` becomes
  `<> 0`. Less assistance in the latest session (-14 then -9) now counts as an
  increase, so lean-out's one-increase-per-lift-per-week rule covers assisted
  lifts. More assistance (-9 then -14) is not an increase.
- `routes/reports.ts`, single and batch exercise-progression: the `maxWeight`
  column is `MAX(CASE WHEN s.is_warmup = 0 THEN s.weight_kg ELSE 0 END)`. For an
  all-negative session with any warm-up set the `ELSE 0` wins and the series
  says 0 instead of -9. Change both to
  `COALESCE(MAX(CASE WHEN s.is_warmup = 0 THEN s.weight_kg END), 0)` (a session
  with only warm-ups still gives 0). `maxReps` and the rest stay as they are.

Tests (`routes/negative-weight.test.ts` unless noted; fix the "(surprising)"
names and comments when you flip a test):
- `/reports/personal-records` now lists, in order, 'Neg Test Bench Press'
  (100), 'Neg Test Assisted Lat Pulldown' and 'Neg Test Assisted Pull-Up' (both
  `maxWeightKg` -9, `repsAtMax` 8, `estimated1RmKg` 0, `dateAchieved` the newest
  of the three dates).
- Workout detail for workout 9103: `prWeightKg` is -14 for both assisted lifts
  (best of the earlier sessions, -18 and -14), and still null for the bench.
- `lib/negative-weight.progression.test.ts`: "less assistance is not counted as
  a weight increase (surprising)" flips: with history -18, -14, -9,
  `recentWeightIncreaseIds([exId], db, today, 30)` contains `exId`. Add: history
  -9 then -14 (more assistance) does not.
- New case: exercise-progression for a lift whose newest session is three working
  sets at -9 plus one warm-up set: `maxWeight` is -9, not 0 (the batch route agrees).
- A PR query must still skip weight 0 and warm-up sets: add one case.

Out: 1RM and load measures (59), the Reports gallery (it shows only lifts with a
positive max weight, on purpose), web PR badge (61).

## Done when

Tests, build, lint and svelte-check pass.
