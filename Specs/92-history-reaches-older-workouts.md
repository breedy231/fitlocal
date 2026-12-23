# 92: History can reach every workout

Step 4 of 4 of the History project. Depends on 89 (fixed order) and 91. Edits
`packages/web/src/routes/history/+page.svelte` and its test; adds
`packages/web/src/lib/history-list.ts` with a unit test.

## Goal

Workouts older than the newest 50 can be seen, edited and deleted.

## Today

- Reproduced: with 63 workouts in the database, `GET /workouts` returns 50. The
  page never sends `offset`, so the other 13 cannot be reached without a search
  that finds them. A search has the same limit of 50.
- Read: the calendar goes back to any month and colours days with workouts, but
  tapping a day whose workout is not in the loaded 50 does nothing.

## Scope

1. `lib/history-list.ts`, two pure functions:
   - `appendPage(loaded, page)`: adds the page's rows whose id is not loaded yet.
   - `mergeFirstPage(fresh, loaded, pageSize)`: `fresh` first, then the loaded
     rows that sort after the last fresh row (date descending, then id
     descending). When `fresh` has fewer than `pageSize` rows it is the whole
     list, so nothing is kept. This stops a refresh after a delete from throwing
     away the older pages. Use it only when the loaded rows are the unfiltered
     list. When a search starts, changes or is cleared, start again from the first
     page alone; else old matches would stay with gaps between them.
2. Page size 50. The first page keeps the plain `/workouts` path (shared cache).
   Later pages use `limit=50&offset=<rows loaded>`, plus `exerciseName` during a
   search. A page with fewer than 50 rows is the last one.
3. Load the next page by itself when an empty marker after the last row comes
   near the screen (`IntersectionObserver`, with a margin of about one screen).
   No new button and no change in look, except the existing spinner while a page
   loads. One request at a time. Disconnect the observer on unmount. Without
   `IntersectionObserver`, do nothing.
4. If a later page fails, keep the rows and show "Couldn't load older workouts."
   with "Try again" (at least 44px high) at the end. Do not retry by itself.
5. Calendar tap on a day that is not loaded: clear any search, load pages one
   after another until that date is loaded, the last loaded date is before it,
   or the list ends. Then open and scroll to the row. A later tap or a search
   cancels it. If the date is not found, do nothing, as now.
6. Page answers go through the latest guard from 91: one for an old search is
   dropped. Key the `#each` by workout id.
7. Deleting rows needs no special case: the offset is the number of rows loaded,
   and the server's list got shorter by the same number.

## Tests

- Unit: `appendPage` with an overlap of one row; `mergeFirstPage` with a deleted
  row, a new row on top, two rows on one date across the page edge, and a short
  first page.
- Component, with a stub `IntersectionObserver` and 120 made-up workouts:
  reaching the end asks for `offset=50`, then `offset=100`, then nothing more;
  all 120 rows show once. Delete one of 100 loaded rows: 99 stay after the
  refresh, and the next request says `offset=99`.
- Tapping a calendar day whose workout is number 110 opens it.
- A search with 60 matches loads the second page with the search in it.
- Clearing a search that had 60 matches shows exactly the first page, and the
  next request says `offset=50`.
- A failed second page shows the sentence; "Try again" loads it.

Out of scope: changing the API's limit, jumping to a month.

## Done when

New tests fail before and pass after; tests from 89 to 91 pass; build, API and web
tests and lint pass; `svelte-check` shows 0 errors.
