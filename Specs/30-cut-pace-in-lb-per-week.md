# 30: Cut pace judged in pounds a week

## Goal

Goal `cut` promises "1-1.5 lb a week", but `computeWeightPace`
(`packages/shared/src/leanout.ts`) judges a cut with bands in % of body weight
(`CUT_RATE_*_PCT`). Those match the promise at only one body weight and drift as he
loses weight. Brendan's decision (2026-12-10): **judge the cut in lb/week.**
Lean-out keeps its % bands.

## Scope

In:
- `packages/shared/src/leanout.ts`: replace `CUT_RATE_TOO_FAST_PCT`,
  `CUT_RATE_ON_TRACK_MAX_PCT`, `CUT_RATE_GAINING_PCT` with lb/week constants:
  - too fast: losing more than 2.0 lb/week
  - on track: losing 0.75 to 2.0 lb/week (inclusive both ends)
  - too slow: from losing 0.75 up to gaining 0.5 lb/week
  - gaining: gaining more than 0.5 lb/week
  (Target 1-1.5 lb/week; bands are a little wider so water swings don't flip
  the status, the same idea as the lean-out bands.)
- `computeWeightPace` with goal `'cut'`: compute the weekly change in lb from
  the same two 7-day means it already uses, round it to 0.1 lb, and pick the
  pace by comparing that ROUNDED value with the lb bands (the same number as
  `weeklyRateLb`), so the edge tests are exact. Today's code does the same with
  the rounded % rate. Keep `weeklyRatePct` in the response (other code reads it) and add
  `weeklyRateLb` (rounded to 0.1, never `-0`) to `LeanoutWeight` for every goal.
- Web: `weeklyRateLb` in `packages/web/src/lib/cut-card.ts` should use the API
  value when present. Any cut copy that states the bands must say lb/week.
- `scripts/daily-briefing.py` `build_leanout_block`: for a cut, show the rate as
  lb/week (from `weeklyRateLb`) and the band text as "goal 1-1.5 lb/week";
  lean-out text unchanged.
- Update the leanout tests (`packages/api/src/lib/leanout.test.ts`): rewrite
  every cut test with lb-based inputs, not only the band-edge rows (edges at
  -2.0, -0.75, +0.5). Test weights are in kg, so old cut inputs land in a
  different band now: e.g. the `too_slow` cut rows near lines 62-66 and the
  `asCut` route test near lines 142-148 must be rewritten. Lean-out rows keep
  their inputs and expected paces; whole-object assertions (e.g. line 50)
  may only gain `weeklyRateLb` (null when there is no rate).
- Delete the NIGHT_TODOS.md line that starts
  `- packages/shared/src/leanout.ts:18-20 cut pace bands`.

Out:
- Lean-out bands, the on-track rule (pace + lifts), intake estimate, UI layout.

## Done when

- Tests for each lb band and edge, for goal 'cut', at two body weights
  (e.g. 150 lb and 220 lb) giving the same pace for the same lb change.
- Lean-out paces unchanged and passing; svelte-check 0 errors.
