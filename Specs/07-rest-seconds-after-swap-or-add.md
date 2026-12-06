# 07: Swapped-in and added exercises use their own rest time right away

## Goal

After a mid-workout swap or add, the new exercise rests the 60s default until
the page is reloaded, whatever its saved rest time is. Carry the real rest
time into the local entry, the same way PR #140 (commit `4c90771`) carried
`primaryMuscles`. Read that commit first: this is the same change for one more
field.

## Current behaviour (verified in code)

- `newLocalExercise` in `packages/web/src/lib/workout/exercise-ops.ts`
  hard-codes `restSeconds: 60`. Pinned by the test
  `'uses the 60s default rest and has no PR weight or last performance'` in
  `exercise-ops.test.ts`.
- After a reload, `GET /workouts/:id` gives each entry
  `restSeconds: exercises.rest_seconds ?? 60`.
- The data is already on both things the user picks from:
  - swap alternative (`GET /generate-workout/replace`,
    `packages/api/src/routes/generate.ts`): `restSeconds: e.rest_seconds ?? 60`,
    typed as `restSeconds: number` on `GeneratedAlternative`
    (`packages/shared/src/generation.ts`);
  - search result (`GET /exercises/search`, `routes/exercises.ts`): the full
    exercise row, so `restSeconds: number | null`. The web `SearchResult`
    interfaces just don't declare it.
  No API or shared-package change is needed.

## Behaviour wanted

`newLocalExercise` takes one more optional trailing parameter,
`restSeconds?: number | null`, after `primaryMuscles`. The entry's
`restSeconds` is that value when it is a finite number ≥ 0, otherwise 60.
**0 must be kept as 0** (`planRest` treats 0 as "timer off"). `null`,
`undefined`, `NaN`, negatives and non-numbers → 60.

Wiring (all in `packages/web`):
- `routes/log/[id]/+page.svelte` `swapExercise`: add
  `restSeconds?: number | null` to the `alt` parameter type and pass
  `alt.restSeconds` through.
- `lib/workout/AddExerciseSheet.svelte`: add `restSeconds?: number | null` to
  `SearchResult`, and pass `r.restSeconds` as a fourth argument of `onSelect`
  (update the `Props.onSelect` type).
- `lib/workout/ExerciseSearchSheet.svelte`: add the same optional field to its
  `SearchResult`.
- `+page.svelte` `addExerciseToWorkout`: accept the fourth argument and pass
  it through.
- Update the doc comment on `newLocalExercise` (it says rest is the 60s
  default until reload).

## Tests (update the pin first, then make it pass)

`exercise-ops.test.ts`:
- Split the pinned test: keep "has no PR weight or last performance" as is;
  replace the rest assertion with: 150 → 150; 0 → 0; omitted, `null`, `NaN`,
  `-5`, `'90' as unknown as number` → 60.
- Existing calls with five arguments (also in `workout-summary.test.ts`) must
  keep compiling and passing unchanged.

`rest-plan.test.ts`: `planRest` on an entry built by
`newLocalExercise(..., 150)` with one set ticked and one open gives
`seconds: 150`; built with 0 gives `null`; with a `supersetGroup` it is still
30.

`packages/api/src/routes/log-flow.test.ts` (same style as the #140 test there:
`UPDATE exercises SET rest_seconds = ?`, restore in `finally`): with
`rest_seconds = 150` on Incline Bench, the alternative for Bench has
`restSeconds` 150, `GET /exercises/search?q=LogFlow Incline` returns it with
`restSeconds` 150, and after swapping it in, the reloaded entry's top-level
`restSeconds` is 150. With `rest_seconds = NULL`: alternative 60, search
`null`, reload 60. These pin the contract; they should pass without API
changes. If one does not, stop and write it up in `NIGHT_TODOS.md`.

## Out of scope

`prWeightKg` and `lastPerformance` on the local entry (still filled only on
reload); the superset 30s rule; the rest-time editor; any API change.

## Done when

No `restSeconds: 60` literal remains in `newLocalExercise`; tests above pass;
`npx svelte-check@4 --threshold error` is clean; check list green. Morning
review: swap an exercise with a non-60s rest on the phone and tick a set.
