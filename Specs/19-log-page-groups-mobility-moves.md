# 19: Workout log shows logged stretches in their own group, not as lifts

## Goal

Past workouts (imported from Fitbod) and trainer programs can contain
stretch, mobility and foam-roll moves as logged exercises. On the workout log
page they currently appear as ordinary exercise cards mixed in with the lifts
(e.g. a June pull day opens with Wall Slide Stretch, Shoulder Squeeze, and two
arm circles before Dumbbell Row). Brendan only wants to see these as warm-up
or cool-down, not as part of the workout itself (decided 2026-12-07).

Depends on spec 18 (the extended `MOBILITY_PATTERN`).

## Scope

In: `web/src/routes/log/[id]/+page.svelte` and the grouping helpers it uses
(`ExerciseGroups`, `lib/workout/*`).
- Exercises whose name matches `MOBILITY_PATTERN` render in one collapsed
  section titled "Warm-up & stretches" above the working exercises, keeping
  their original relative order. Collapsed by default, with a count, e.g.
  "Warm-up & stretches (4)". Tapping it expands the same cards as today
  (they stay tickable and editable).
- The working list, the rest timer's "next exercise" choice and the
  sink-completed reordering ignore mobility moves (a rest timer should never
  point at "Foam Roll Lats").
- If a workout has no mobility moves, nothing changes on screen.

Out: the API, the DB, recovery, the warm-up/cool-down StretchPhase screens,
History list and reports pages, the header and progress counts beyond what
the grouping needs.

## Done when

- Pure grouping logic (split into mobility vs working, order kept) lives in a
  `.ts` helper with a unit test; `planRest` gets a test showing it skips a
  mobility move as "next".
- Works at 390 and 430 wide; uses existing card and section styles; no new
  colors.
- Build, web tests, lint and `svelte-check` pass. The report says the screen
  was not checked in a browser.
