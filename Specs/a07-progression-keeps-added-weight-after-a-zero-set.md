# a07: A first set with no weight no longer erases the added load

No dependencies. Edits `packages/api/src/lib/progression.ts` and its tests.

## Goal

A dip or pull-up session that opens with an unweighted set, then adds weight,
keeps suggesting the added weight.

## Today (read in the code; noted in the spec 62 review)

`computeProgression` and `computeProgressionBatch` take
`lastWeight = latest.sets[0]?.weightKg`. With sets of 0, 10, 10 kg (none marked
warm-up), `lastWeight` is 0, so "hold" suggests 0, "up" starts from 0, and the
layoff rule is skipped.

## Scope

1. One helper used by both places: if the first set's weight is 0 or null and a
   later set of that session is above 0, return the first weight above 0.
   Otherwise return what the code returns today.
2. If any set of that session has a negative (assisted) weight, keep today's
   behaviour.
3. Remove the `NIGHT_TODOS.md` line about `lastWeight` (spec 62 review).

## Tests

For both functions, made-up data: sets `[0, 10, 10]` on a hold case and on an up
case (fail before); `[10, 0]`, `[0, 0]`, `[-20, -20]` `[0, -20]` and `[0, -20, 10]`
give the same result as before.

Out of scope: how reps are judged, warm-up handling, the generator, stored sets.

## Done when

New tests fail before and pass after; build, API and web tests and lint pass.
