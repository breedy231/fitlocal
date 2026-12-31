# a20: History search box: spinner and clear button side by side; "Delete 1 workout"

Run after a19 (same file). a19 leaves the Edit and Delete buttons in an open row
with `min-h-[44px]`; nothing here touches them.

Edits `packages/web/src/routes/history/+page.svelte` and
`history.component.test.ts`.

## Goal

While a search is pending the clear (x) button is visible and can be tapped, the
box has a name for screen readers, and one workout is not called "1 Workouts".

## Today (read in the code)

The clear button and the search spinner are both `absolute right-3`, so they sit on
top of each other. The input has only a placeholder. The bulk delete dialog says
"Delete 1 Workouts" and "Delete 1 workouts?".

## Scope

1. Clear button: a 44px target (`w-11 h-11`, `right-0`), `aria-label="Clear search"`.
2. Spinner: move left of the clear button (`right-11`). Give the input enough right
   padding for both (`pr-20`).
3. Input: `aria-label="Search by exercise name"`.
4. Bulk delete heading and body use "Workout"/"workout" when the count is 1.

## Tests

- The input and the clear button are found by their labels (fails before).
- While a search is pending, the spinner and clear button do not share the
  `right-3` class.
- One selected row: "Delete 1 Workout" and "Delete 1 workout? This cannot be
  undone." Update the existing assertion that expects the plural.
- Two selected rows: plural, as before.

## Done when

New tests fail before and pass after; the check list in `NIGHT_SHIFT.md` passes,
including `svelte-check`.
