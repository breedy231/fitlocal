# 03: Tests for the untested "Finish Workout" branches

## Goal

"Remove unfinished sets" and "mark all done" decide what gets saved as real
training history. `packages/web/src/lib/workout/finish-flow.ts` and
`unfinished-sets.ts` have tests, but several branches have never been run by
one. Add tests for exactly the gaps listed here. **Tests only: no production
code changes.**

## Scope

In: new `it(...)` cases in `packages/web/src/lib/workout/finish-flow.test.ts`
and `unfinished-sets.test.ts`, reusing the helpers already in those files
(`set`, `exercise`, `workoutOf`, `plan`, `deps`).

Out: any edit to a non-test file; `RestTimer.svelte` (spec 09); the page glue
in `packages/web/src/routes/log/[id]/+page.svelte` (`requestFinish`,
`finishWorkout`); API tests (`log-flow.test.ts` already covers the routes).

## Gaps to cover (each is one test, named for the branch)

`completeAndFinish`:
1. The final `PUT /workouts/:id` fails after every set saved: the promise
   rejects, and every set is still `completed: true` locally (nothing is rolled
   back). Use `deps((p) => p === '/workouts/7')`.
2. `notes: ''` (empty string, not undefined) is sent as `'Completed'`.
3. Default clock: called without the `now` argument, the PUT body's `endedAt`
   is the current time as an ISO string. Use `vi.useFakeTimers()` +
   `vi.setSystemTime(...)`, and restore real timers in a `finally`.
4. A workout with no exercises still sends exactly one request, the PUT.

`removeUnfinished`:
5. An empty plan (`planFinish([])`) returns `true` and sends nothing.
6. A plan whose `removeSetIds` names a set that is no longer in the local
   workout (deleted by hand after the sheet opened): no request for that id,
   returns `true`.
7. A plan whose `removeExerciseIds` names an exercise missing locally: the
   DELETE is still sent, nothing throws, returns `true`, local list unchanged.
8. Exercise deletes are sent before set deletes even when the partially-done
   exercise comes first in the workout (order of `calls`).

The two together (the real "Remove" path the page runs):
9. Bench `[done, open]`, Row `[open, open]`, Treadmill `[open]`:
   `removeUnfinished` then `completeAndFinish` produces, in order,
   `DELETE /workout-exercises/<row>`, `DELETE /sets/<bench open>`,
   `SAVE <bench done> completed=true`, `SAVE <treadmill> completed=true`,
   `PUT /workouts/7`. The never-ticked cardio set ends up completed and is
   never deleted.
`unfinished-sets.ts`:
10. `pluralize(2, 'box', 'boxes')` → `"2 boxes"`; `pluralize(1, 'box', 'boxes')`
    → `"1 box"`; `pluralize(0, 'set')` → `"0 sets"`.
11. `unfinishedSummary` with 2 sets in 1 exercise →
    `"2 sets across 1 exercise aren't marked done."`
12. `planFinish` for a cardio exercise with zero sets: no ids anywhere, all
    counts 0.

## If a test fails

These pin current behaviour. If one fails, the expectation here may be wrong
or you found a bug. Do not change production code: mark that test `it.fails`
with a one-line comment saying what happens instead, and add a line to
`NIGHT_TODOS.md`.

## Done when

All 12 cases exist; `git diff --stat` shows only the two test files (plus
`NIGHT_TODOS.md` if needed); check list green.
