# 77: The weight minus button goes below 0 for assisted exercises

No hard dependencies. Builds on spec 61 (done), which already lets
`stepWeightKg` keep going once a weight is negative.

## Goal

Brendan's decision (2026-12-20): the weight minus button may go below 0 only
for exercises whose name matches "assisted" (case-insensitive, for example
Assisted Pull-Up, Assisted Dip). From 0 (or an empty weight) one tap of the
minus button gives -5 lb. This applies on the live log page AND on the history
edit and back-log pages. Non-assisted lifts keep today's floor at 0.

Why: an assisted weight is stored negative (-14 kg = 14 kg of help), but the
iPhone decimal keypad on the weight box has no minus key, so a new assisted
lift cannot get its first negative weight. In the UI the weight reads as a minus
number of lbs ("-30 lb"). Do not invent new wording such as "assist". Do not
remove `inputmode="decimal"`.

## Scope

In, `packages/web/src`:
1. `lib/workout/weight-units.ts`:
   - Add `export function isAssistedExercise(name: string | null | undefined): boolean`,
     true when `/assisted/i` matches the name (null or undefined is false).
   - `stepWeightKg(kg, deltaLbs, allowNegative = false)`: with `allowNegative`
     true there is no floor at all (`lbsToKg(current + deltaLbs)`, so 0 minus 5
     gives -5 lb). With it false the behaviour is exactly today's (floor at 0
     for a zero, empty or positive weight; no floor once already negative).
     Update the doc comment.
2. Live log page:
   - `routes/log/[id]/+page.svelte`, `adjustWeightLbs(set, deltaLbs)`: add a third
     parameter `allowNegative` and pass it to `stepWeightKg`.
   - `lib/workout/ExerciseCard.svelte`: pass `ex.exercise?.name` through
     `isAssistedExercise` and hand SetRow a new prop (for example
     `allowNegativeWeight`). Update the `adjustWeightLbs` prop type here to the
     3-argument form.
   - `lib/workout/SetRow.svelte`: new prop `allowNegativeWeight?: boolean`
     (default false); `pressWeight` calls `adjustWeightLbs(set, deltaLbs, allowNegativeWeight)`,
     including the press-and-hold repeat. Update the `adjustWeightLbs` prop type.
3. History edit page `routes/history/[id]/edit/+page.svelte`: this page has only
   a plain `type="number"` weight box, no stepper. For a strength exercise
   where `isAssistedExercise(we.exercise?.name)` is true, render a minus and a
   plus button (44px tap targets, same look as SetRow's, `aria-label` "Decrease
   weight" / "Increase weight") on each side of the weight box, stepping 5 lb
   through `stepWeightKg(set.weightKg, delta, true)` and then `set.dirty = true`.
   Widen that row's weight column as needed so it fits at 430px wide. Other
   exercises render exactly as today.
4. Back-log page `routes/history/new/+page.svelte`: same buttons for assisted
   exercises. This page keeps `weightLbs` (lbs) in local state, so step it in
   lbs: `weightLbs = weightLbs + delta` with no floor for an assisted exercise
   (`LocalExercise.name` is available). Do not convert to kg and back. Check
   `buildBacklogRequest` in `lib/workout/backlog.ts` keeps a negative
   `weightLbs` (converts it to a negative `weightKg`, no clamp); if it clamps,
   fix that too.
5. Tests (Vitest, web): in `lib/workout/weight-units.test.ts`: `isAssistedExercise`
   true for "Assisted Pull-Up", "assisted dip", "Machine ASSISTED Chin-Up";
   false for "Pull-Up", "Dip", "", null, undefined. `stepWeightKg(0, -5, true)`
   is -5 lb (`kgToLbs` of the result is -5); `stepWeightKg(null, -5, true)` is -5 lb;
   `stepWeightKg(lbsToKg(-5), 5, true)` is 0; `stepWeightKg(0, -5)` and
   `stepWeightKg(lbsToKg(5), -10)` stay 0 (non-assisted keeps the floor); the
   existing negative-weight test still passes unchanged.

Run `cd packages/web && npx svelte-check@4 --threshold error` (.svelte files change).

Out of scope: a sign switch, removing `inputmode="decimal"`, API changes (a
negative weight is already stored and validated), adding steppers to
non-assisted exercises, the cardio layout. Tonight's agent cannot view the
pages; morning review checks the three pages at 390px.

## Done when

An assisted exercise's minus button goes from 0 to -5 lb on the log, history
edit and back-log pages; every other exercise still stops at 0. Tests, build,
lint and svelte-check pass.
