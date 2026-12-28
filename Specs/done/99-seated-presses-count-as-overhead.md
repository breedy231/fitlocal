# 99: Seated and standing free-weight presses count as overhead for injuries

No dependencies. Edits `packages/api/src/lib/injury.ts` and
`lib/injury.test.ts`.

## Goal

With only the "Overhead" injury rule on, the app must not suggest a seated
dumbbell press.

## Today (reproduced)

| Name | overhead | free-weight push |
|---|---|---|
| Seated Dumbbell Press | no | yes |
| Seated Barbell Press | no | yes |
| Standing Barbell Press | no | yes |
| Dumbbell Press | no | yes |
| Shoulder Press Machine | yes | no |

These are shoulder presses, with the load above the head. Only the other rule,
"Free-weight pushing", removes them.

## Scope

1. Add to the `OVERHEAD` pattern: `seated` or `standing`, then `dumbbell`,
   `barbell` or `kettlebell`, then `press` as a whole word, with only spaces or
   hyphens between them:
   `\b(?:seated|standing)[\s-]+(?:dumbbell|barbell|kettlebell)[\s-]+press\b`.
2. Add the other word order the same way: `scripts/jefit-index.json` has
   "Barbell Seated Press" and "Dumbbell Seated Press Palms In".
3. Update the comment above the pattern: a bare "Dumbbell Press" stays out,
   because it usually means the flat bench press. So does "Machine Seated Press",
   which can be a chest press.

(I tried a dumbbell and barbell version of rule 1: existing API tests pass.)

## Tests

In `lib/injury.test.ts`, with only the `overhead` rule on:
- Removed (fail before): "Seated Dumbbell Press", "Seated Barbell Press",
  "Standing Barbell Press", "Standing Kettlebell Press", "Dumbbell Seated Press".
- Kept: "Dumbbell Press", "Incline Dumbbell Press", "Machine Seated Press",
  "Seated Cable Row", "Seated Dumbbell Curl", "Seated Leg Press",
  "Standing Calf Raise".
- An allowed exercise id still wins over the rule.

When done, remove the `NIGHT_TODOS.md` line that begins
`packages/api/src/lib/injury.ts:22 OVERHEAD regex`, and add one:
`getMusclesForExercise('Seated Dumbbell Press')` returns `['chest']`, so recovery
and volume count it as chest work.

Out of scope: muscle mapping, the free-weight rule.

## Done when

New tests fail before and pass after; build, API and web tests and
lint pass.
