# 08: Remove unused imports and lower the lint warning limit

## Goal

`npm run lint` passes with 138 warnings against `--max-warnings=200`
(root `package.json`). Remove one mechanical batch and lower the limit so the
count cannot creep back.

Counts on main today, by rule: `svelte/require-each-key` 93,
`@typescript-eslint/no-unused-vars` 32, `svelte/prefer-svelte-reactivity` 13.
None are auto-fixable. This spec touches **only** `no-unused-vars`, and only
the 20 listed below. First run `npm run lint` and write down your own starting
count; if it is not 138, the list below still applies, only the arithmetic at
the end changes.

## Fix these 20 (and nothing else)

Unused imports: delete the name from the import (delete the whole import line
if it becomes empty).
1. `packages/api/src/lib/generator.ts`: `type RepRange`
2. `packages/api/src/lib/health-xml-parser.ts`: `pipeline`, `createGunzip`,
   `unlinkSync` (3)
3. `packages/api/src/routes/import.ts`: `and`
4. `packages/api/src/routes/reports.ts`: `desc`
5. `packages/api/src/routes/workouts.ts`: `like`; and
   `packages/api/src/routes/workouts.test.ts`: `type DatabaseType` (2)
6. `packages/web/src/routes/+page.svelte`: `BarChart`
7. `packages/web/src/routes/generate/+page.svelte`:
   `ActiveProgramExercise as ProgramExercise`
8. `packages/web/src/routes/history/+page.svelte`: `goto`
9. `packages/web/src/routes/reports/+page.svelte`: `Expandable`,
   `VolumeWorkout`, `PersonalRecord as PR`, `VolumeHeatmapWeek as VolumeWeek` (4)

Unused local type aliases: delete the line.
10. `packages/web/src/routes/reports/+page.svelte`: `type MuscleData`,
    `type FrequencyWeek` (2). If that leaves an imported type unused (a new
    warning), remove that import too.

Unused `{#each}` variables:
11. `packages/web/src/routes/history/[id]/edit/+page.svelte`: delete the unused
    index in `{#each workout.exercises as we, exIdx}` and
    `{#each we.sets as set, idx}` (2).
12. `packages/web/src/routes/+page.svelte`: in `{#each labels as label, idx}`
    rename the unused item to `_label` (1).

Before deleting anything, `grep` the file for the name to confirm the only
hit is the declaration. If a name is used after all, leave it and say so in
`NIGHT_TODOS.md`.

## Do NOT touch (these need judgement)

- Every `svelte/require-each-key` and `svelte/prefer-svelte-reactivity`
  warning. Adding keys changes how lists re-render.
- The other 12 `no-unused-vars` warnings, where a value is computed and never
  read. Deleting them may hide a bug or drop a planned feature:
  `LOWER_TARGETS` (generator.ts), `placeholders` (progression.ts), `y`
  (challenges.ts), `allDates` (reports.ts), `sqlite` (reports.test.ts), `totalDays`
  (VolumeHeatmap.svelte), the `lbsToKg` prop (ExerciseCard.svelte),
  `showFrequencyDetail` / `showVolumeDetail` / `showMuscleDetail` /
  `showPRDetail` (reports page), `pushCurrentEndpoint` (settings page).
- No `eslint-disable` comments. No changes to `eslint.config.js`. No
  underscore-renaming of anything except item 12.

## Lower the limit

After the fixes, run `npm run lint` and read the new total (expected
138 − 20 = 118). In the root `package.json`, change the `lint` script to
`--max-warnings=<new total + 7>` (expected 125). Change only that number.

## Done when

- New total is at most (starting count − 20), with 0 errors.
- `git diff` shows only removed imports / aliases / each-variables in the
  files listed, the `_label` rename, and the one number in `package.json`.
- `npm run build` passes (proves nothing removed was used), and
  `cd packages/web && npx svelte-check@4 --threshold error` is clean.
- All tests pass unchanged; check list green.
