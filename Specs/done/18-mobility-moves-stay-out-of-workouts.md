# 18: Stretch and foam-roll moves stay out of the working part of a workout

## Goal

Brendan's rule (decided 2026-12-07): stretching, mobility and foam-rolling
moves belong only in the warm-up stretches before a workout and the cool-down
stretches after it (`StretchPhase.svelte`, fed by `/stretches` from
`api/src/lib/stretches.ts`). They must never be picked, suggested or offered
as a working exercise. They DO still count toward muscle recovery.

The shared rule already exists: `MOBILITY_PATTERN` in
`packages/shared/src/mobility.ts` (used by reports, leanout and reentry). The
generator and swap code don't use it, and his imported history has these moves
logged hundreds of times (Foam Roll Upper Back 296, Wall Slide Stretch 141,
Forward/Backward Arm Circle ~145, Shoulder Squeeze 84), so history-based
picking can surface them.

## Scope

In:
1. `MOBILITY_PATTERN`: add "wall slide" and "shoulder squeeze" (scapular
   squeeze). Keep it conservative (read the comment in the file). Add both to
   its test, plus a loaded look-alike that must NOT match.
2. `api/src/lib/generator.ts`: `generateWorkout` never picks an exercise whose
   name matches `MOBILITY_PATTERN` as a main exercise (filter the pool built
   from `SELECT ... FROM exercises`, around line 387).
3. `api/src/routes/generate.ts` swap alternatives (around line 149): never
   offer one.
4. The Add Exercise search used on the log page (`AddExerciseSheet.svelte`,
   `/exercises/search`): leave them out of results unless the typed query itself
   matches `MOBILITY_PATTERN` (so "foam roll" still finds them on purpose).
   Prefer doing this in the web component, not the shared endpoint, since
   `InjuryCard` and others also use the endpoint.

Out (do not touch):
- `generateFromProgram`: a trainer's program that lists a stretch keeps it
  (spec 19 handles how it shows on the log page).
- Recovery: `MUSCLE_KEYWORDS` / `getMusclesForExercise` in `recovery.ts` must
  keep mapping e.g. "Foam Roll Glutes" to glutes. Add a test that pins this.
- `STRETCH_LIBRARY`, `StretchPhase.svelte`, the warm-up and cool-down flow.
- Logged history and the DB.

## Done when

- Tests: generator with a pool where a foam-roll move has the most history
  never returns it; swap alternatives never include one; the search filter
  hides them for "glute" and shows them for "foam roll"; recovery still maps
  "Foam Roll Glutes" to glutes. Each must fail before the change.
- Build, API and web tests, lint and `svelte-check` pass.
- Remove the NIGHT_TODOS line about stretch/foam-roll names in recovery.ts
  (decided: they keep counting).
