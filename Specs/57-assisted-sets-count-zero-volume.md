# 57: An assisted set counts 0 toward volume, through one shared helper

Assisted lifts series, spec 2 of 6 (56 to 61). No dependencies on the others
(spec 61 has a web twin of this rule; it does not need this one first).

## Goal

Brendan's decision (2026-12-15), rule 1: an assisted set (negative `weight_kg`)
counts 0 toward volume, never negative volume. Today volume is
`reps * weight_kg * multiplier` in about ten places, so an assisted set
subtracts. Example from `routes/negative-weight.test.ts`: doing assisted work
made a day's `/reports/volume` total 68 instead of 500, and `/deload-check`
read -864, -672, 68 as two weeks of rising volume.

## Scope

In:
- New `packages/api/src/lib/volume.ts` (next to `performed-sets.ts`, same style):
  - `setVolumeSql(alias = 's'): string`: raw SQL text
    `(CASE WHEN <a>.weight_kg > 0 THEN <a>.reps * <a>.weight_kg * <a>.multiplier ELSE 0 END)`.
    Validate the alias like `performedSetSql` does. A NULL reps or multiplier
    gives NULL as before (SUM ignores it).
  - `SET_VOLUME = (alias = 's') => sql.raw(setVolumeSql(alias))` (Drizzle fragment).
  - `setVolumeKg(reps: number | null, weightKg: number | null, multiplier: number | null): number`:
    the JS twin; `weightKg > 0 ? (reps ?? 0) * weightKg * (multiplier ?? 1) : 0`.
- Use it in every place that sums volume. Find them by searching
  `s.reps * s.weight_kg` (and `reps ?? 0) * (` in `lib/recovery.ts`):
  - `routes/reports.ts`: `/reports/volume` (`totalVolume`), the single and batch
    exercise-progression queries (`sessionVolume`, two places), `/reports/summary`
    (`totalVolumeKg`). Keep each `CASE WHEN s.is_warmup = 0 THEN ... ELSE 0 END`
    wrapper and put the helper inside it.
  - `routes/recovery.ts`: `/deload-check` (`weeklyVolume`).
  - `routes/challenges.ts`: both `type === 'volume'` sums (the 4-week average and
    `computeCurrentValue`).
  - `routes/achievements.ts`: `totalVolumeLbs` (keep the `* 2.20462`).
  - `lib/recovery.ts`: the two `load` lines in `computeAllMuscleRecoveries`
    (historical session load and current fatigue) become `setVolumeKg(row.reps, row.weight_kg, row.multiplier)`.
- Leave alone: `/training-load` in `routes/recovery.ts` (it already keeps only
  `weight_kg > 0`, so assisted sets already add 0; do not touch its query), and
  the one-off backfill query in `migrate.ts` (history of a past migration).
- Cardio and mobility exclusion, `PERFORMED_SET()` and warm-up rules at every
  call site stay exactly as they are.

Tests:
- `lib/volume.test.ts`: `setVolumeSql` against an in-memory `better-sqlite3`
  table, same style as `strength.sql.test.ts`: weights 100, 0, -9 with reps 5
  give 500, 0, 0; NULL multiplier gives NULL; a bad alias throws. `setVolumeKg`
  agrees with the SQL on the same inputs.
- `routes/negative-weight.test.ts` (flip each; fix the "(surprising)" names and
  the comments that explain them):
  - exercise-progression `sessionVolume` becomes `[0, 0, 0]`; `maxWeight` stays
    `[-18, -14, -9]`. The batch-route test still matches the single route.
  - `/reports/volume` `totalVolume` becomes `[0, 0, 500]`.
  - `/reports/summary` `totalVolumeKg` becomes 500.
  - `/deload-check`: `weeklyVolumes` become `[0, 0, 500]`, `consecutiveWeeks` is 1,
    `suggest` is false.
  - `/training-load` test stays as is (`currentLoad` 94).
- `lib/recovery.test.ts`: one case that an assisted set adds no fatigue (a muscle
  trained only with a negative-weight set reads full recovery, like an untrained
  one). Use that file's existing helpers.
- Challenges: insert a `volume` challenge row for the current month straight
  into the DB (columns in `schema/index.ts`, table `challenges`), log only
  assisted sets this month, and check `GET /challenges/current` gives
  `currentValue` 0 (use the `negative-weight.test.ts` setup: temp
  `DATABASE_PATH` plus `migrate.ts`; a new file `routes/assisted-volume.test.ts`
  is fine). Achievements are covered by the helper tests only.

Out: PRs and weight series (58), 1RM and training-load decisions (59), the web
workout summary (61), changing what the multiplier means.

## Done when

Tests, build, lint and svelte-check pass.
