# 91: History shows the current search, new data and failed loads

Step 3 of 4 of the History project. Depends on 90. Edits
`packages/web/src/routes/history/+page.svelte` and its test.

## Goal

The list always matches the search box, picks up fresh data, and never says you
have no history when the load failed.

## Today (all reproduced in component tests)

1. Type "ben", then "bench". If the "ben" answer arrives last, the box says
   "bench" and the list shows the "ben" results.
2. A failed search leaves the earlier results on screen with no message.
3. When the first load fails, the page says "No workout history yet."
4. A search with no matches also says "No workout history yet."
5. Open the page more than a minute after an earlier visit, with a new workout
   on the server. The cached list is shown and `/workouts` is requested again,
   but the new answer is never used: the `$effect` only fills an empty list. The
   new workout stays missing until you leave and come back.

## Scope

1. Use `createLatestGuard()` from `$lib/latest-request` for search and clear. An
   older answer or error changes nothing, including the spinner. Clearing the
   search also cancels a search still waiting on its 300 ms timer.
2. When the box is empty, the list follows `workoutCache.data` each time it
   changes. A cache refresh that arrives during a search must not replace the
   search results; it shows once the search is cleared.
3. When fresh list data arrives, drop stored details (spec 90) and request the
   open row again, so its sets are not older than the list. Keep the old detail
   on screen until the new one arrives. Selected rows that no longer exist are
   removed from the selection.
4. Messages, in the existing empty-state box:
   - search with no matches: `No workouts match "<text>".`
   - first load or search failed: `Couldn't load your workouts.` and a
     "Try again" button (at least 44px high) that repeats the same request.
     After a failed search do not leave the previous results under it.
   - loaded and really empty: "No workout history yet." as now.
   A failed background refresh with a list on screen stays silent, as now.
   `cachedGet` does not report errors. Treat "not loading and `data` is null"
   as failed; do not change `api-cache.svelte.ts`.

## Tests

One for each of the five cases above (each fails before), plus:
- "Try again" after a failed first load shows the list.
- A deleted row does not come back when the refreshed list arrives.

Out of scope: paging, the calendar's own failed load.

## Done when

New tests fail before and pass after; tests from 89 and 90 pass; build, API and web
tests and lint pass; `svelte-check` shows 0 errors.
