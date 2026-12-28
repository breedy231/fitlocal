# a12: A 90 second rest no longer reads "2m"

No dependencies. Edits `routes/programs/[id]/+page.svelte` and
`routes/generate/+page.svelte`; adds `lib/rest-format.ts` and its test (all under
`packages/web/src`).

## Goal

Program rest times are shown exactly.

## Today (read in the code)

Both pages use `Math.round(seconds / 60)` + "m" from 60 seconds up, so 90 reads
"2m" and 150 reads "3m".

## Scope

1. `lib/rest-format.ts`: `formatRestSeconds(s)` gives `45s`, `1m`, `1m 30s`
   (the format of the rest chips in `lib/workout/ExerciseCard.svelte`).
2. Use it in both pages, keeping the word "rest" and the rule that 0 or null shows
   nothing.

## Tests

45, 60, 90, 120 and 150 seconds.

Out of scope: `ExerciseCard.svelte`, showing a rest of 0, other layout.

## Done when

New tests pass; neither page divides rest by 60 itself; build, API and web tests
and lint pass; `svelte-check` shows 0 errors.
