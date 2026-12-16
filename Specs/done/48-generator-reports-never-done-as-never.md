# 48: The generator reports a never-done lift the way the swap panels do

## Goal

On the generate page a lift that has never been done shows "Last done: 7d ago".
Brendan's decision (2026-12-15): it should say "never", the same as the swap
panels.

Why it says 7d: `lib/generator.ts` ranks a never-done exercise as
`NEVER_DONE_DAYS` (7), and `buildExercise` (in `generateWorkout`) and
`generateFromProgram` also put that same number in the response field
`lastPerformedDaysAgo`. The swap route (`routes/generate.ts`, the
`/generate-workout/replace` handler) ranks it as 7 too, but reports
`NO_HISTORY_DAYS_AGO` (999, a local constant at the top of that file) in
`lastPerformedDaysAgo`. The web helper `formatDaysAgo` (`web/src/lib/days-ago.ts`)
prints 999 as "never".

## Scope

In:
- `lib/generator.ts`: export `NO_HISTORY_DAYS_AGO = 999` next to
  `NEVER_DONE_DAYS` (with a short comment: the value the response carries for
  "no history"; the web shows it as "never"). `routes/generate.ts` imports it
  and deletes its local copy. Value stays 999.
- `ScoredExercise` gets a `neverDone: boolean` set in `scoreExercisesWithDates`
  (true when the exercise has no date in `lastDates`). `buildExercise` reports
  `lastPerformedDaysAgo: e.neverDone ? NO_HISTORY_DAYS_AGO : Math.round(e.daysSince * 10) / 10`.
- `generateFromProgram`: same rule where it builds `ex` (the exercise has no
  `lastDate`). The focus score there keeps using `daysSince` (7 for a never-done
  lift). Do not change it.
- Ranking must not change: `score`, `daysSince`, muscle picking, the focus pick,
  and the chosen exercises stay exactly as they are. Only the reported field
  changes.
- Web consumers, already checked (re-check by searching `lastPerformedDaysAgo`
  under `packages/web/src`): `routes/generate/+page.svelte` (two places) and
  `lib/workout/InlineSwapPanel.svelte` only pass it to `formatDaysAgo`, which
  prints 999 as "never". `lib/workout/add-cardio.ts` builds a cardio row with
  `0` itself. `start-payload.ts` does not send the field to the API. Nothing
  sorts on it, compares it or does maths with it. If your search finds any other
  use that treats it as a real number, handle it and say so in the commit.
- Comments only: update the header comment in `web/src/lib/days-ago.ts` (the
  generator now sends 999 for no history too, not only the swap route), and add
  a line on `lastPerformedDaysAgo` in both interfaces in
  `packages/shared/src/generation.ts`: "999 means never done; show as 'never'".
  Rebuild shared after editing it.

Tests:
- `generator.test.ts`: the two tests that expect `7` for a never-done lift
  (`generateWorkout reports 7 days...`, `generateFromProgram reports 7 days...`)
  now expect `NO_HISTORY_DAYS_AGO`. Rename them and drop the "how it behaved
  before spec 45" comment.
- Add a test that a lift done about 3 days ago still reports about 3 (not 999),
  next to a never-done one in `generateFromProgram`.
- Existing ranking and selection tests (`generator.test.ts`,
  `generate.replace.test.ts`, `completed-filter.test.ts`) pass unchanged.
- `web/src/lib/days-ago.test.ts` already covers 999 as "never"; no change unless
  you add a case.

Out: the scoring formula, `NEVER_DONE_DAYS`, the swap route's ranking, cardio
rows, any UI redesign.

## Done when

Tests, build, lint and svelte-check pass.
