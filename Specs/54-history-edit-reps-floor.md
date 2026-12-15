# 54: History edit page keeps reps at 0 or more

## Goal

Since spec 44 the API answers 400 for negative reps. On
`packages/web/src/routes/history/[id]/edit/+page.svelte` the reps inputs use
`parseInt(value) || 0` with no floor (the `updateReps` function, and the inline
`onchange` handler on the second reps input, around line 262, that sets
`set.reps = parseInt(e.currentTarget.value) || 0`). Typing "-1" is kept, the save
PATCH gets 400 and the page shows "Failed to save changes".
`lib/workout/SetRow.svelte` already does `Math.max(0, parseInt(...) || 0)`.

## Scope

In:
- Add a small pure helper, `parseReps(value: string): number`, in a new file
  `packages/web/src/lib/workout/reps.ts`: whole number, `NaN` or blank gives 0,
  negative gives 0, `"7.9"` gives 7 (same as parseInt). Use it in both places on
  the edit page. Leave `SetRow.svelte` alone.
- Both inputs get `min="0"`.
- Tests in `reps.test.ts`: `"8"`, `""`, `"abc"`, `"-1"`, `"0"`, `"7.9"`,
  `"  12 "`.
- Search the edit page for any other `parseInt`/`parseFloat` write into a set
  field that the API validates with `minimum: 0` and note it in the commit
  (weights are out of scope: assisted lifts, see `draft-assisted-lifts.md`).
- `history/new` already clamps through `buildBacklogRequest`; do not change it.

Out: weights, RPE, the API.

## Done when

Web tests, build, lint and svelte-check pass.
