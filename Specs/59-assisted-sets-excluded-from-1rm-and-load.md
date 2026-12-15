# 59: Assisted sets are left out of 1RM, training load and strength estimates, on purpose

Assisted lifts series, spec 4 of 6 (56 to 61). No dependencies; it changes no
behaviour. It can land before or after 57 and 58. It turns today's accidental
exclusions into stated rules, with tests, so a later "fix" does not start
feeding assisted weights into maths that cannot use them.

## Goal

Brendan's decision (2026-12-15) fixes the rules for volume (57) and records
(58). The remaining reads of `weight_kg` need an answer too. They all keep only
`weight_kg > 0` today. The answer for each, derived from the rules:

- Estimated 1RM (Epley): a one-rep max for a lift where the weight is help has no
  meaning, and the formula would give a wrong number. **Excluded.** An assisted
  lift has no e1RM (0 in the `estimated1RmKg` columns, no points in the history).
- Training load (`/training-load`): load is volume, and an assisted set is 0
  volume (rule 1). **Excluded**, which is what the `weight_kg > 0` filter already
  does.
- Lean-out lift retention (`routes/leanout.ts`, built from e1RM sessions):
  no e1RM, so **excluded**.
- Strength benchmarks (`/reports/benchmarks`): ratios of 1RM to body weight, so
  **excluded**.
- New-exercise weight estimate (`estimateWeightForNewExercise` in
  `lib/progression.ts`): it averages other lifts' working weights; an assisted
  weight is not a load. **Excluded.**

## Scope

In (comments and tests only; no query changes):
- `lib/strength.ts`: add to the doc comments of `epley1RM` and `epley1RMSql`:
  "A weight of 0 or less (an assisted lift logs a negative weight) has no 1RM and
  returns 0, on purpose (Brendan, 2026-12-15)."
- A one-line comment next to each `weight_kg > 0` that implements one of the
  rules above: `/reports/exercise-1rm-history`, the `estimated1RmKg` column in
  both exercise-progression queries, `/reports/benchmarks`, `/training-load`,
  the lean-out query in `routes/leanout.ts`, and the query in
  `estimateWeightForNewExercise`. Wording: "Assisted (negative) sets are left
  out on purpose: see Specs/59." Do not change any condition. Do not add the
  comment to `/reports/personal-records`, the PR-weight query or
  `recentWeightIncreaseIds` (spec 58 changes those).
- Tests:
  - `lib/strength.test.ts`: `epley1RM(-18, 8)` and `epley1RM(-18, 1)` are 0
    (the existing `negative-weight.test.ts` case covers this too; keep one).
  - `routes/negative-weight.test.ts`: rename the three tests in the "e1RM"
    block so they no longer say "(surprising)": they now describe the rule
    ("an assisted lift has no e1RM"). Same assertions.
  - `/training-load` test in that file: rename the same way (assisted sets add
    nothing, only the bench set counts). Same assertions.
  - `routes/leanout.route.test.ts` or `lib/leanout.test.ts` (whichever already
    seeds lift sessions): one case that an assisted-only lift adds no lift
    session. If neither file has a convenient seed, put it in
    `negative-weight.test.ts` using the `/leanout-status` route.
  - `lib/progression.test.ts`: `estimateWeightForNewExercise` gives 0 for a
    lift whose only history is assisted sets with a shared muscle group, same as
    a lift with no history. (Use two accessory-class names that share a muscle,
    as that file's existing estimate tests do.)

Out: any change of the rules above, a different way to compare assisted strength,
spec 57 and 58 areas.

## Done when

Tests, build, lint and svelte-check pass.
