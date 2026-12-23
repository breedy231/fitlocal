# 89: The History page is pinned by tests, and its list has a fixed order

Step 1 of 4 of the History project (see `Specs/README.md`). No dependencies.
Adds a component test; edits the two `ORDER BY`s in
`packages/api/src/routes/workouts.ts`.

## Goal

`packages/web/src/routes/history/+page.svelte` deletes workouts, one and many at
a time, and has no component test. Pin what works before steps 2 to 4 change it.
Also give `GET /workouts` one fixed order, which step 4 needs to load pages.

## Today

- Read: `GET /workouts` sorts by `date DESC` only (both the plain and the
  `exerciseName` query). Two workouts on one date have no defined order, so
  SQLite may put them in a different order for different pages. That can repeat
  one workout and miss another. A run with three workouts on one date happened
  to give newest id first; nothing promises it.

## Scope

1. In both queries, order by `date` descending, then `id` descending.
2. `packages/web/src/routes/history/history.component.test.ts`, in the style of
   `routes/settings/goal-mode.component.test.ts` (mock `$lib/api` and
   `$app/environment`; made-up data). Before each test, reset the mock and make
   it reject **before** calling `invalidateCache('/')`: that call makes earlier
   pages fetch again, and an answer there would fill the cache for the next test.

Pin these, all true today:
- Rows show the date, notes, exercise count and "done/total sets" for a
  part-finished workout.
- Tapping a row opens it with its exercise names and sets; tapping again closes it.
- Delete asks first. Cancel sends nothing. Confirm sends
  `DELETE /workouts/:id` once and removes that row only.
- A failed delete keeps the row and shows "Failed to delete workout".
- Edit mode: tapping rows selects, the bar counts them, confirm sends one
  `DELETE /workouts/bulk` with exactly the chosen ids, and those rows go.
- A failed bulk delete keeps the rows and the selection.
- Leaving edit mode clears the selection.
- Typing a search asks for `/workouts?exerciseName=...` (encoded) after the
  300 ms pause; clearing it shows the full list.
- Tapping a calendar day opens the loaded workout of that date.

Do **not** pin how many detail requests are made, stale searches, or the text
of an empty or failed list: steps 2 and 3 change those.

In `routes/list-query.test.ts`: five workouts on one date, inserted out of id
order among other dates, read with `limit=2` and offsets 0, 2, 4, give each id
once and in descending id order. This may pass before; say so in the commit.

Out of scope: any change to the page itself.

## Done when

Build, API and web tests and lint pass; `svelte-check` shows 0 errors.
