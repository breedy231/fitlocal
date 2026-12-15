# 56: An assisted lift (negative weight) can be back-logged

Assisted lifts series, spec 1 of 6 (56 to 61). No dependencies; lands alone.

## Goal

Brendan's decision (2026-12-15): assisted lifts are first-class. A negative
`weight_kg` means help (-14 = 14 kg of assistance). Every other write path
already accepts a negative weight (`routes/negative-weight.writes.test.ts`).
Back-log refuses it twice: the API body schema and the web form builder.

## Scope

In, API:
- `packages/api/src/lib/backlog.ts`: in `backlogWorkoutBody`, the set property
  `weightKg: { type: ['number', 'null'], minimum: 0 }` loses `minimum: 0`
  (same shape as `sets.ts`). `reps` keeps `minimum: 0`.
- No other change in that file: sets are stored as given, `completed = 1`.

In, web:
- `packages/web/src/lib/workout/backlog.ts`, `buildBacklogRequest`: the weight
  is `Number.isFinite(lbs) ? lbs * KG_PER_LB : 0` (negative kept, zero stays 0,
  blank or NaN gives 0). Update the doc comment ("blank or negative inputs
  become 0" becomes "blank inputs become 0; negative is an assisted lift").
  Reps still floor at 0 through `wholeNumber`.
- `routes/history/new/+page.svelte`: the weight input already has no `min`; do
  not add one.

Tests:
- `negative-weight.writes.test.ts`: flip "POST /workouts/backlog rejects -18 kg
  with a 400 (surprising)" to expect 201 and read the stored set back: -18 kg,
  `completed = 1`. Keep the 0 kg boundary test. Rename the describe block that
  holds it from "write paths that refuse it" to something true (all paths accept
  it now), or move both tests next to the accepting ones.
- `workouts.backlog.test.ts`: one case: posting the same body with a negative
  weight twice under one `clientKey` answers 201 then `duplicate: true` with the
  same id (the body hash must cope with a negative number).
- `web/src/lib/workout/backlog.test.ts`: the test "a cleared or bad number input
  becomes 0, never NaN or a negative" has `{ reps: -3, weightLbs: -10 }`; it now expects `weightKg` of about -4.536 for that
  set (reps still 0); rename the test ("... never NaN; a negative weight is kept"). Add `weightLbs: -30` giving about -13.6 kg.

Out: the other places an assisted weight is read (specs 57 to 61).

## Done when

Tests, build, lint and svelte-check pass.
