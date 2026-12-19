# 63: The generate page and swap panel show a negative suggested weight

Assisted lifts series follow-up to spec 61 (which left these places out). No
dependencies.

## Goal

An assisted lift's suggested weight is negative (-14 kg is 14 kg of help; the
progression keeps it, see specs 60 and 62). Five places on the web hide any
suggested weight that is not above zero, so the generated workout shows no
weight at all for an assisted pull-up. They must show a negative weight the
same way as a positive one: the number in lbs, as the page already writes it
(for example "@ -30 lbs"). Do not invent new wording such as "assist".

## Scope

In, `packages/web/src`:
1. `lib/workout/weight-units.ts`: add and export
   `hasWeight(kg: number | null | undefined): kg is number`, true when `kg` is
   a finite number that is not 0. Doc comment: "A weight worth showing: any
   non-zero value, so an assisted (negative) weight is included."
2. Replace the "above zero" checks with `hasWeight(...)`:
   - `routes/generate/+page.svelte` lines near 560, 673, 774 and 1024
     (`ex.suggestedWeightKg > 0`, `ex.suggestedWeightKg && ex.suggestedWeightKg > 0`
     and `alt.suggestedWeightKg > 0`). Import `hasWeight` next to the existing
     `kgToLbs` import.
   - `lib/workout/InlineSwapPanel.svelte` line 63 (`alt.suggestedWeightKg > 0`).
   Keep the text inside each block exactly as it is (`@ {kgToLbs(...)} lbs`,
   `· {kgToLbs(...)} lbs`).
   Search the two files for any other `suggestedWeightKg >` / `weightKg > 0`
   display check before you finish and convert it too, but leave checks that
   decide behaviour (not display) alone.

Tests (web, Vitest), in `lib/workout/weight-units.test.ts`:
- `hasWeight(null)`, `hasWeight(undefined)`, `hasWeight(0)`, `hasWeight(NaN)` are
  false; `hasWeight(20)` and `hasWeight(-14)` are true.

Out: how a negative weight is typed on the live log page (see
`draft-assisted-weight-entry.md`), the API, any other page.

## Done when

Web tests, build, lint and svelte-check pass (a `.svelte` file changed).
