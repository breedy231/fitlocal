# a02: History bulk delete removes only the selected rows you can see

No dependencies. Edits `packages/web/src/routes/history/+page.svelte` and
`history.component.test.ts`.

## Goal

"Delete Selected" never deletes a workout that is hidden by a search.

## Today (read in the code)

Select two workouts in edit mode, then type a search that shows only one of them.
`selectedIds` keeps both, the button says "Delete Selected (2)", and `bulkDelete`
sends both ids. The hidden workout is deleted without being on screen. The same
happens to a selected row from an older page, because a search drops loaded pages.

## Scope

1. Add a derived list: the selected ids that are also in `workouts` (what the page
   shows now).
2. The button label, its disabled state, the confirm dialog's counts and
   `bulkDelete`'s request use that list.
3. After a delete, behave as today (selection cleared, edit mode off).
4. Do not remove hidden rows from `selectedIds`: clearing the search shows them
   selected again.
5. Remove the `NIGHT_TODOS.md` line about history `bulkDelete` and rows selected
   before a search (spec 91 code review).

Edge cases: every selected row hidden (button disabled, no count); a search that
is still loading (the old rows are on screen, so they are what counts).

## Tests

- Select two, search so one is hidden: the label and dialog say 1, and the request
  body holds only the shown id (fails before).
- Clear the search: both are selected again and the label says 2.
- The existing bulk delete tests pass unchanged.

Out of scope: single delete, the API route, button sizes, select-all.

## Done when

New tests fail before and pass after; build, API and web tests and lint pass;
`svelte-check` shows 0 errors.
