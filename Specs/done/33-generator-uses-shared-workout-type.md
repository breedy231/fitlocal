# 33: Generator uses the shared GeneratedWorkout type

## Goal

`GeneratedWorkout` is declared twice: `packages/api/src/lib/generator.ts`
(~line 195) and `packages/shared/src/generation.ts` (~line 27). Spec 28 had to
add `runsThisWeek`/`runsTarget` to both. One type, in shared.

## Scope

In:
- Delete the API copy; import the type (and any sibling duplicate types such
  as the exercise entry, if they are also duplicated) from `fitlocal-shared`.
- Where the two differ, the shared one must end up describing what the
  generator really returns (check `routes/generate.ts` too, including
  `injuryLabel`, `volumeReductionPct`, `isInCut`, `trainingMode`). Make
  optional what is optional. Exception: keep `trainingMode` OPTIONAL in the
  shared type (the comment in `generation.ts` says why: cached responses from
  older servers). The generator still always sets it.
- Rebuild shared before type-checking (`npm run build -w packages/shared`).
- Delete the NIGHT_TODOS.md line that starts
  `- packages/api/src/lib/generator.ts:195`.

Out: any behavior change. The `/generate-workout` JSON must be byte-for-byte
the same for the same input; no field renamed or removed.

## Done when

`tsc` clean for api and web, svelte-check 0 errors, all tests green, and a
test (or the existing ones) shows the response shape unchanged.
