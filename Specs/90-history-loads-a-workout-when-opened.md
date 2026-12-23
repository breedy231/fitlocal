# 90: History loads a workout's sets when it is opened

Step 2 of 4 of the History project. Depends on 89 (its tests must stay green).
Edits `packages/web/src/routes/history/+page.svelte` and its test.

## Goal

Opening History costs one workout request, not 21, and every row can be opened.

## Today (reproduced in a component test)

With 50 workouts, opening the page makes 21 `/workouts` requests: the list, then
`/workouts/:id` for the first 20. Every search does the same again. Each detail
request runs history queries for last performance and records that this page
never shows. The service worker keeps only 50 API answers, so these 20 also push
out other pages' offline copies.

Rows 21 to 50 are never loaded: opening row 30 shows Edit and Delete but no
exercises, and no request is made.

## Scope

1. Remove `enrichWorkouts`. The list items already carry the counts the closed
   rows show.
2. Keep loaded details apart from the list, in a `$state` record from workout id
   to `WorkoutDetail`. When a row opens and has no detail, request
   `/workouts/:id`. Opening it again uses the stored one.
3. While it loads, show the page's existing small spinner in the row. If it
   fails, show "Couldn't load this workout." with a "Try again" button (at least
   44px high). Edit and Delete stay available in both states.
4. Two rows opened quickly: each answer is stored under its own id, so an answer
   never shows in the wrong row. A row closed while loading keeps its result.
   Do not start a second request for an id that is still loading.
5. A calendar tap that opens a row loads it the same way. Use one function for
   both ways.
6. Search highlighting, the List/Card switch and `HrSummary` stay the same.

A trade-off to state in the commit: offline, only workouts opened before can be
opened, where the newest 20 used to be stored on each visit.

## Tests

Extend `history.component.test.ts`:
- 50 workouts: after load, exactly one request to a path starting `/workouts`
  (fails before: 21). A search makes one more.
- Opening row 30 requests `/workouts/30` and shows its exercise (fails before).
- Close and open again: no second request to `/workouts/30` itself
  (`HrSummary` may load its own `/hr` data again).
- A failed detail shows the sentence; "Try again" then shows the exercise.
- Open A (slow), open B (fast), A answers last: B's row shows B's exercise.

Out of scope: the API's detail query, paging, search.

## Done when

New tests fail before and pass after; the tests from 89 pass; build, API and web
tests and lint pass; `svelte-check` shows 0 errors.
