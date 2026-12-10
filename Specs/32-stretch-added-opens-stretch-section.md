# 32: A stretch added mid-workout opens the stretch section

## Goal

On the log page, adding a stretch/foam-roll move through Add Exercise puts it
in the collapsed stretch section (`packages/web/src/lib/workout/MobilityGroup.svelte`,
`open` starts `false`). He only sees a toast and has to find and open the
section. After adding one, he should see it.

## Scope

In:
- When an exercise added through Add Exercise (or a swap) is a mobility move
  (use the existing `isMobilityExercise` from
  `packages/web/src/lib/workout/mobility-groups.ts`; don't re-implement it), expand the stretch
  section and scroll the new card into view (respect `prefers-reduced-motion`:
  no smooth scroll then).
- Keep the section's manual open/close working; adding a lift must not open it.
  The simplest shape is probably an `open` prop the page can set (`$bindable`),
  but follow the existing code.
- Unit-test the decision ("should this add open the section?") as a pure
  helper in `packages/web/src/lib/workout/`. If spec 34's component-test setup
  is already on the branch, add a component test too.
- Delete the NIGHT_TODOS.md line that starts
  `- packages/web/src/lib/workout/MobilityGroup.svelte:14`.

Out: how stretches are grouped, the toast text, the finish flow.

## Done when

Tests pass, svelte-check 0 errors, and the harness 390px screenshot shows the
open section after an add (seed data only).
