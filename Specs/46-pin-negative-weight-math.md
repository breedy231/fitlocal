# 46: Pin what the math does with a negative set weight

## Goal

Brendan's decision (2026-12-13): a negative `weight_kg` is valid. It is how an
assisted lift (assisted pull-up, assisted dip) is logged. So no `minimum: 0`
rule is added for weight (the old draft is dropped; spec 44's rule for reps
stays).

But the e1RM, volume and PR math (`s.reps * s.weight_kg * s.multiplier`,
`MAX(s.weight_kg)`) was written for positive weights, and the progression
tests describe assisted machines with a positive counterweight. Nobody has
written down what happens to a negative one. This spec only finds out and
pins it. It changes no behaviour.

## Scope

In:
- Tests only. For a set with a negative weight (for example -18 kg x 8) and
  a mixed history (-18, -14, -9 kg over three sessions), pin today's result
  of: each set write path accepting it (`routes/sets.ts`, and the three
  bodies in `routes/workouts.ts`); e1RM; session and weekly volume; PR
  detection (is -9 a PR over -14?); the progression suggestion for the next
  session; the deploy guard and any report total that sums volume.
- Where today's result is clearly wrong for an assisted lift (for example
  volume going negative and lowering a weekly total, or "less assistance"
  not counting as progress), still pin it, mark the test name with
  `(surprising)`, and add one line per case to `NIGHT_TODOS.md` with
  file:line. Do not fix it.
- List the surprising cases under LOOK CLOSELY AT in the report, so Brendan
  can decide the rules for assisted lifts.

Out: any change outside test files and `NIGHT_TODOS.md`.

## Done when

Tests, build and lint pass.
