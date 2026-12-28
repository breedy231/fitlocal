# a09: Training Balance leaves out muscles with no performed sets

No dependencies. Edits `packages/api/src/routes/reports.ts`
(`/reports/muscle-distribution`) and `routes/reports.test.ts`.

## Goal

A planned but untouched workout adds nothing to Training Balance.

## Today (read in the code)

The query keeps every `workout_exercise` of the last 30 days and counts 0 for one
with no ticked set, so its muscles are returned with `sets: 0` and drawn as 0%
rows. When those are the only rows, the page divides by a total of 0 and shows
`NaN%` (`routes/reports/+page.svelte`, "Training Balance").

## Scope

Drop muscles whose total is 0 from the response. Same shape; an empty list shows
the existing "No data yet". Exercises with only warm-up sets also give 0 and are
dropped.

## Tests

- Only unticked sets in the window: `muscles` is `[]` (fails before).
- One performed chest exercise and one unticked leg exercise: only chest muscles
  are returned.

Out of scope: the page, other reports, report exclusions.

## Done when

New tests fail before and pass after; build, API and web tests and lint pass.
