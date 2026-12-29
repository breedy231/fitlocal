# a03: Deleting a routine asks first

No dependencies. Edits `packages/web/src/routes/routines/+page.svelte`; adds
`routines.component.test.ts` beside it.

## Goal

One stray tap must not remove a routine for good.

## Today (read in the code)

The trash button calls `deleteRoutine(id)`, which sends the DELETE at once. There
is no confirm and no undo. The button is 28px (`w-7 h-7`), next to Export.
Deleting a program already asks first.

## Scope

1. `deleteRoutine` takes the name too and returns unless
   `confirm(\`Delete "${name}"? This cannot be undone.\`)` is true, the same text as
   `routes/programs/+page.svelte`.
2. Make the trash button 44px (`w-11 h-11`, like Export), with
   `aria-label="Delete {routine.name}"`. Move the two buttons so they do not
   overlap, and widen the title's right padding if needed.

## Tests

Component test with a mocked `api` (see `routes/programs/import.component.test.ts`):
- confirm answers false: no DELETE, the routine stays (fails before).
- confirm answers true: one DELETE, the routine leaves the list.

Out of scope: an undo, the programs page, the API.

## Done when

New tests fail before and pass after; build, API and web tests and lint pass;
`svelte-check` shows 0 errors.
