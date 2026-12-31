# a15: A goal weight or calorie target of 0 is refused

No dependencies. Decided: 0 is refused, and a 0 already stored is treated as unset.

## Goal

A 0 typed by mistake cannot be saved. Today the API accepts it, the weight chart
draws a goal line at 0 lbs, and other code treats the same 0 as "not set".

## Scope

API, `packages/api/src/routes/goals.ts`:

1. `updateGoalsBody`: `targetCalories` gets `minimum: 1`; `targetWeightKg` gets
   `exclusiveMinimum: 0` in place of `minimum: 0`. `null` still clears.
2. Read a stored 0 (or less) in those two columns as null in `goalsResponse`,
   `/goals/daily-nutrition` (`calories.target`) and both returns of
   `/goals/weight-trend`. `/goals/weekly-progress` already treats 0 as unset.
3. `lib/assistant/context.ts`: do not list a target calories or goal weight of 0.

Web:

4. `lib/cut-goal-form.ts`, `cutGoalsError`: Daily Target below 1 gives
   "Daily Target must be 1 or more."; Goal Weight of 0 or less gives
   "Goal Weight must be more than 0.". Empty stays fine.
5. `lib/settings/GoalCards.svelte`: `min="1"` on those two inputs.

Stored data: **no row is changed, migrated or deleted.** The fix is on read and on
new writes only.

Out of scope: maintenance calories, protein target and max heart rate (0 is still
accepted there), a migration.

## Tests

- `goals.test.ts`: the test "refuses negative numbers but accepts 0 and null"
  changes: `targetCalories: 0` and `targetWeightKg: 0` answer 400 and store
  nothing; `maxHr: 0` is still accepted; null still clears.
- A `user_goals` row with 0 inserted directly: `/goals`, `/goals/daily-nutrition`
  and `/goals/weight-trend` answer null for both, and the row still holds 0 after.
- A body with a valid field and a 0 target writes neither.
- `cut-goal-form.test.ts`: the all-zero case now returns the Daily Target message;
  zero maintenance and protein alone still pass. Daily Target and Goal Weight now
  give their new messages for every bad value (negative or not a number too), so
  update the existing assertions that expect "... must be 0 or more." for those
  two fields (the `it.each` of negatives, "rejects non-numeric text", "reports the
  first bad field"). Maintenance and Protein Target keep the old message.
- `lib/settings/GoalCards.component.test.ts`, "a negative number shows the error
  and sends nothing": expects "Daily Target must be 1 or more.".

## Done when

New tests fail before and pass after; the check list in `NIGHT_SHIFT.md` passes.
