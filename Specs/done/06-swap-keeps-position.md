# 06: A swapped exercise keeps its position after reload

## Goal

Fix the bug pinned by the `it.fails` test in
`packages/api/src/routes/log-flow.test.ts`
(`describe('swap position after finished exercises have sunk')`).

Current behaviour: the log page moves finished exercises to the bottom of the
on-screen list (`sinkCompleted` in `packages/web/src/lib/workout/exercise-ops.ts`).
When the user swaps an exercise, `buildSwapRequest` sends
`displayOrder: index`, where `index` is the exercise's **on-screen** index
(`workout.exercises.indexOf(ex)` in `routes/log/[id]/+page.svelte`). The
server (`POST /workouts/:id/exercises` in `packages/api/src/routes/workouts.ts`)
stores that number as `display_order`. The server's order never sank, so after
a reload the swapped-in exercise can jump ahead of exercises it was below.

Example from the test: server order Squat 0, Crunch 1, Bench 2, Chest Fly 3.
Squat and Crunch are finished, so the screen shows Bench, Chest Fly, Squat,
Crunch. Swapping Chest Fly sends `displayOrder: 1`; the new exercise is stored
at 1 and reloads above Bench.

## Behaviour wanted

A swap replaces a slot, so the server decides the position: when
`replaceWorkoutExerciseId` is present and valid, the new `workout_exercises`
row takes the **replaced row's** `display_order`. The `displayOrder` in the
request body is ignored for swaps. When `replaceWorkoutExerciseId` is absent
(a plain add), nothing changes: the body's `displayOrder` (default 0) is used.

## Change

`packages/api/src/routes/workouts.ts`, handler for
`POST /workouts/:id/exercises`: inside the transaction the code already
selects the old row (`{ workoutId }`) to check it belongs to this workout.
Also select `displayOrder`, and insert the new row with
`displayOrder: old ? old.displayOrder : displayOrder`. This applies to both
shapes (with `sets` and the legacy shape without). The 404 for a
`replaceWorkoutExerciseId` that is missing or in another workout is unchanged.

`packages/web/src/lib/workout/exercise-ops.ts`: do **not** change the body
`buildSwapRequest` builds (an older cached client sends the same thing). Only
update its doc comment to say the server keeps the replaced exercise's
position and ignores `displayOrder` on a swap.

## Tests

1. In `log-flow.test.ts`, change `it.fails('BUG: a swap keeps its on-screen
   position after a reload'` to a plain `it('a swap keeps its position after a
   reload, even when finished exercises have sunk on screen'`, and replace the
   `// BUG (low severity, not fixed here)` comment with one line saying the
   server keeps the replaced row's position. Do not change the test body. Run
   it before the fix to confirm it is the failing-as-expected test.
2. Add to the same `describe`:
   - Reloaded order for that scenario is exactly
     Squat, Crunch, Bench, Incline Bench (`names(...)`), and the new row's
     `displayOrder` is 3.
   - A swap sent with a wrong `displayOrder` (send 99 with a hand-built
     `app.inject`, and once with no `displayOrder` at all) still lands in the
     replaced exercise's slot.
   - Swapping the same slot twice after a sink keeps the slot both times.
   - A plain add (no `replaceWorkoutExerciseId`) still uses the body's
     `displayOrder` (existing "appends it" test covers this; just make sure it
     still passes).
3. All other tests in `log-flow.test.ts`, `workouts.atomic.test.ts` and
   `exercise-ops.test.ts` pass unchanged.

## Out of scope

- The client's `displayOrder: old.sets.length > 0 ? index : 0` rule and the
  test helper `swap()` that mirrors it.
- Renumbering `display_order` of other exercises, or fixing workouts already
  stored with a wrong order. No migration.
- The on-screen sink behaviour.

## Done when

`git grep -n "it.fails" -- packages/api/src/routes/log-flow.test.ts` finds
nothing; the new tests pass; check list green.
