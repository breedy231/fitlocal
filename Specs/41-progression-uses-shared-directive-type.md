# 41: One ProgressionDirective type

## Goal

`ProgressionDirective` is declared twice with the same members:
`packages/api/src/lib/progression.ts:12` and
`packages/shared/src/exercises.ts:5`. Keep the shared one. Same cleanup as
spec 33 did for `GeneratedWorkout`.

## Scope

In:
- In `progression.ts`, delete the local declaration, import the type from
  `fitlocal-shared`, and re-export it (`export type { ProgressionDirective }`)
  so `generator.ts` (imports it from `./progression.js`) and any test keep
  working without edits.
- `npm run build -w packages/shared` before type-checking.
- Delete the NIGHT_TODOS.md line that starts
  `- packages/api/src/lib/progression.ts:12`.

Out: any behavior change, the other types in `progression.ts`
(`ExerciseClass`, `RepRange`), and the shared package source.

## Done when

`npm run build` (tsc) is clean, API and web tests pass, lint passes. The diff
is a few lines and changes no runtime code.
