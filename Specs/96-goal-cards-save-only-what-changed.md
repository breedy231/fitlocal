# 96: The Cut Phase card saves only what you changed

Step 4 of 5 of the health data project. After 95 (same page). Edits
`routes/settings/+page.svelte` and `lib/cut-goal-form.ts` with its test; adds
`lib/settings/GoalCards.svelte` and a component test (all under
`packages/web/src`).

## Goal

Saving one target can never clear or change another.

## Today (1 and 2 reproduced in component tests, 3 read)

1. When `GET /goals` fails or is still loading, the form is empty but "Save Cut
   Goals" works. One tap sends null for all six fields and wipes every target:
   `{"maintenanceCalories":null,"targetCalories":null,"targetProteinG":null,"targetWeightKg":null,"cutStartDate":null,"cutEndDate":null}`.
   "Save goal mode" next to it is disabled until the goals load.
2. The goal weight is shown in whole pounds and sent back from that text. With a
   made-up 70.5 kg stored, saving without touching anything sends 70.30690096252415.
3. A cut date stored in a wrong format before spec 73 is sent back on each save,
   and the API refuses the whole save (see `NIGHT_TODOS.md`).

`PUT /goals` leaves a missing key alone and clears one sent as null, so sending
only the changed fields fixes all three.

## Scope

1. In `lib/cut-goal-form.ts` add two pure functions:
   - `cutFormFrom(goals)`: the six form strings, by today's rules (weight in
     whole pounds, empty text for null).
   - `cutGoalsPatch(form, goals)`: a body with only the fields whose text differs
     from `cutFormFrom(goals)`; an emptied field is null. Same parsing and
     pound-to-kilogram conversion as today.
2. Compare with the goals the form was filled from. `cachedGet` can give an old
   copy first and a fresh one later: when newer goals arrive, refill the untouched
   fields and move their starting point together, field by field. After "End cut"
   the four cleared fields start from null. After a save, the values just
   saved become the new starting point, so a second save sends nothing again.
3. Nothing changed: send no request and show the same "Cut goals saved!" toast.
4. Disable "Save Cut Goals" until the goals have loaded, like "Save goal mode".
   Typing before the load finishes must not be overwritten by it: only fill
   fields the user has not touched.
5. Move the Goal Mode and Cut Phase cards, with their state and handlers, to
   `lib/settings/GoalCards.svelte`, same markup and position. "End cut" and the
   default dates button keep working as they do.

## Tests

First, pin on the old code: the form shows stored goals; "End cut" asks, then
sends exactly its four nulls; a negative number shows the error and sends
nothing. Then:
- Goals request fails: the button is disabled and nothing is sent (fails before).
- 70.5 kg stored, only protein changed: the body is `{"targetProteinG":...}`
  (fails before).
- A stored date of `2099-1-5`, only calories changed: no date in the body (fails
  before). Clearing that date sends `cutStartDate: null`, if the input can show it.
- A stale copy, then a fresh one with another protein target, then only calories
  changed: the body has calories only.
- "End cut", then the old target typed again: it is sent.
- An emptied field sends null. No change sends no request.
- Unit tests for both functions.
`goal-mode.component.test.ts` passes unchanged.

When done, remove the `NIGHT_TODOS.md` line that begins
`packages/web/src/routes/settings/+page.svelte:88-89 resends stored cut dates`.

Out of scope: whether 0 is a valid target (draft exists), showing decimals.

## Done when

New tests fail before and pass after; build, API and web
tests and lint pass; `svelte-check` shows 0 errors.
