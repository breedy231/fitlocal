# 97: Report exclusions and injury lists keep exercises they cannot look up

Step 5 of 5 of the health data project. After 96 (same page). Edits
`lib/InjuryCard.svelte` and `routes/settings/+page.svelte`; adds
`lib/settings/ExclusionsCard.svelte`, `lib/exercise-names.ts` and tests (all
under `packages/web/src`).

## Goal

A dropped connection while Settings loads can no longer remove an exercise from
the report exclusions or, worse, from the injury "avoid" list.

## Today (1 and 2 reproduced in component tests, 3 read)

Both cards look up each id with `/exercises/:id` and drop the ones that fail.
The next save writes the shorter list.

1. `fitlocal-report-exclusions` is `[11,22]` and the request for 22 fails.
   Excluding 33 stores `[11,33]`. 22 is back in the reports.
2. The injury has `avoidExerciseIds: [11, 22]` and the request for 22 fails.
   "Update Restrictions" sends `avoidExerciseIds: [11]`. Exercise 22 can be
   suggested again.
3. When `GET /injury` itself fails, the card looks as if there is no injury.
   Saving a new one replaces the stored one.

## Scope

1. `lib/exercise-names.ts`: `loadExerciseNames(ids)` returns one
   `{ id, name }` per id, in order. A failed lookup gives the name
   `Exercise #<id>`, so the row stays on screen and can still be removed.
   A 404 (`ApiError` with status 404: the exercise was deleted) is the one case
   where the id is left out.
2. Use it in both cards. Loading alone must not write to localStorage.
3. Adding or removing before the names have loaded must not lose ids: for
   exclusions, change the stored id list itself, not the list of names, and drop only ids
   that a finished lookup answered with 404. For the
   injury card, disable Save until its lists have loaded.
4. If `GET /injury` fails, show "Couldn't load your injury settings." with a
   "Try again" button (at least 44px high) and no form. An answer of null still
   shows the empty form.
5. Stored text that is not an array of whole numbers counts as an empty list,
   as today for invalid JSON.
6. Move the Report Exclusions card to `lib/settings/ExclusionsCard.svelte` with
   the same markup, and guard its search with `createLatestGuard()`, so an older
   answer cannot replace a newer one.

## Tests

- Cases 1, 2 and 3 above (each fails before).
- A 404 leaves the id out, and the next save drops it.
- Removing an `Exercise #22` row works.
- Pin first on the old code: with every lookup working, add, remove and save
  behave as today, and clearing the injury asks first.
- An old search answer that arrives last is ignored.

Out of scope: how reports use the list, moving exclusions to the server.

## Done when

New tests fail before and pass after; build, API and web
tests and lint pass; `svelte-check` shows 0 errors.
