# 61: The web shows, steps and scores a negative weight (assisted lift)

Assisted lifts series, spec 6 of 6 (56 to 61). No hard dependencies. The "PR"
badge on an assisted set only appears once spec 58 (API sends a PR weight for
assisted lifts) has landed; before that `prWeightKg` is null for them and no
badge shows, which is safe.

## Goal

Brendan's decision (2026-12-15): assisted lifts (negative `weight_kg`, -14 = 14
kg of help) are first-class everywhere. The web hides, floors or mis-scores a
negative weight in six places. In the UI a negative weight reads as a minus
number of lbs (for example "-30 lb"); `kgToLbs` already handles negatives.
Do not invent new wording such as "assist".

## Scope

In, `packages/web/src`:
1. `lib/workout/weight-units.ts`, `stepWeightKg`: the "never below 0" floor
   stops applying once the shown weight is already negative. Rule: let
   `current = kgToLbs(kg)`; if `current < 0` the result is `lbsToKg(current + deltaLbs)`
   (it may go further negative, or step up through 0); otherwise it is
   `lbsToKg(Math.max(0, current + deltaLbs))` as today. So the minus button
   never takes a positive or empty weight below 0 (typing a negative is how an
   assisted weight is first entered; see `draft-assisted-weight-entry.md`),
   but it keeps working once the weight is negative. Update the doc comment.
2. `lib/workout/rest-plan.ts`, `isNewPR`: drop the `set.weightKg > 0` clause.
   A PR is a working (not warm-up) set with a non-zero weight that is greater
   than `prWeightKg`: -9 beats -14, a positive set beats a negative best, -14
   does not beat -9, 0 is never a PR. A null or undefined `prWeightKg` is still
   never a PR.
3. Show a negative weight instead of hiding it:
   - `lib/workout/WorkoutCard.svelte`, `setSummary`: `s.weightKg && s.weightKg > 0`
     becomes a non-zero check, so it prints "8 × -30 lb".
   - `routes/history/+page.svelte`: the `{#if set.weightKg && set.weightKg > 0}`
     before "@ ... lbs" becomes a non-zero check.
   - `lib/workout/SetRow.svelte`, the "Last session" line: `lastSet.weightKg > 0`
     becomes `lastSet.weightKg !== 0`.
   - `routes/reports/+page.svelte`, Personal Records list: show the estimated-1RM
     figure (`...e`) only when `pr.estimated1RmKg > 0` (assisted lifts have none).
4. `lib/workout/workout-summary.ts`, `computeSummary` (the finish screen):
   - volume: `totalVolumeLbs += Math.max(0, weightLbs) * (set.reps ?? 0)`
     (an assisted set adds 0, the web twin of spec 57).
   - best set: it starts at 0 and only a heavier set replaces it, so an assisted
     lift always reports "0 lbs x 0". Track whether a best exists: a set with a
     non-zero weight replaces the best when there is none yet or when it is
     greater (-9 beats -14, +100 beats -30). Sets with weight 0 or null never
     become the best; an exercise with no weighted set still reports
     `bestSetLbs: 0, bestReps: 0`.
   - `avgWeightLbs` stays the plain average of the shown weights (it may be negative).

Tests (web, Vitest):
- `weight-units.test.ts`: from -30 lb, -5 gives -35 lb and +5 gives -25 lb; from
  -2.5 lb, +5 gives +2.5 lb; from 0 or null, -5 stays 0 (existing test); from
  5 lb, -10 stays 0 (existing test).
- `rest-plan.test.ts`: `isNewPR` true for -9 over a best of -14; false for -14
  over -9; true for 5 over a best of -9; false for -9 over a best of 5; false
  for weight 0 over -1 (existing); warm-up and null-best cases unchanged.
- `workout-summary.test.ts`: a lift with sets at -30 lb, -25 lb, -25 lb, 8 reps
  each gives `totalVolumeLbs` 0, `bestSetLbs` -25, `bestReps` 8, `avgWeightLbs`
  -27 (rounded as the code rounds); the existing cases pass unchanged.

Out: how to type a negative weight on the live log page (see
`draft-assisted-weight-entry.md`), the API, the Reports gallery filter
(`maxWeight > 0`, which keeps only loaded lifts on purpose), the history edit
page (its weight input is type number and already accepts a negative).

## Done when

Web tests, build, lint and svelte-check pass.
