# 22: Finishing a workout ignores unticked stretch sets

## Goal

Since spec 19, logged stretch / mobility / foam-roll moves sit in the collapsed
"Warm-up & stretches" section of the log page. The finish flow still treats
their unticked sets as unfinished work: they inflate the count on the finish
sheet, "Mark all" ticks them, "Remove" deletes them, and the all-done
celebration waits for them.

Brendan's decision (2026-12-07): **unticked stretch sets are ignored.** They
are not counted, not ticked, not deleted, and they don't hold anything up.
Sets he did tick stay ticked and saved as they are today.

"Stretch move" means the exercise name matches `MOBILITY_PATTERN`
(`packages/shared/src/mobility.ts`), the same rule spec 18/19 use.

## Scope

In:
- `packages/web/src/lib/workout/unfinished-sets.ts` (`planFinish` and
  whatever counts unfinished sets) and `finish-flow` logic: leave mobility
  exercises out of "unfinished".
- The all-done check on `routes/log/[id]/+page.svelte` (celebration /
  auto-finish prompt): mobility exercises don't block it.
- Tests in `finish-flow.test.ts` / the unfinished-sets test.

Out:
- The API and DB. Unticked stretch sets stay in the workout exactly as stored
  (no delete, no auto-complete).
- Cardio handling in the finish flow (unchanged).
- The rest timer (spec 19 already skips mobility moves).

## Behavior

| workout | finish sheet shows | Mark all | Remove |
|---|---|---|---|
| lifts all done, 4 stretches unticked | no sheet, finishes directly (same as a fully done workout) | n/a | n/a |
| 1 lift with 2 unticked sets + unticked stretches | "2 unfinished sets" (lift only) | ticks the lift's sets only | removes the lift only |
| only stretches in the workout, none ticked | same as an empty workout today (read how that case behaves; don't change it) | | |
| stretch with 1 of 3 sets ticked | the ticked set stays saved; the other two are ignored | | |

## Done when

- Tests for each row; the first two fail before the change.
- Build, web tests, lint and `svelte-check` pass. The report says no browser check was done.
