# 45: A never-done exercise counts as done 7 days ago, everywhere

## Goal

`lib/generator.ts` (around line 226) scores a never-done exercise as if it
was last done 7 days ago. The swap-alternatives code in `routes/generate.ts`
(around line 252, `let daysSince = 999`) treats it as 999 days. So a
never-done exercise ranks low when a workout is generated and high when one
is swapped. Brendan's decision (2026-12-13): 7 days everywhere. New moves are
not pushed to the top.

## Scope

In:
- One shared constant (for example `NEVER_DONE_DAYS = 7`) used by both
  places. The generator's result must not change.
- `routes/generate.ts`: a never-done exercise uses the constant instead of
  999. Check what the response does with the value (a "days since" field or
  label, sort order) and keep a never-done exercise from being shown as
  "done 7 days ago" if the response or the page shows that number: keep
  whatever marks it as never done today.
- Tests: `generator.test.ts` pins the generator's value; 
  `generate.replace.test.ts` pins that a never-done alternative ranks the
  same as one done exactly 7 days ago, and below one done 10 days ago.

Out: the scoring formula, muscle targets, anything else in the generator.

## Done when

Tests, build, lint and svelte-check pass.
