# 11: PDF import loads match candidates once, and its match rule gets tests

Depends on PR #143 (`packages/api/src/lib/exercise-name-match.ts`) being on
main; if that file does not exist, skip this spec.

## Goal

`POST /programs/import-pdf` in `packages/api/src/routes/programs.ts` calls
`loadMatchCandidates(db)` (a GROUP BY over every exercise and workout) once
**per exercise**, inside the day loop and the exercise loop. Nothing in the
loops changes the `exercises` or `workout_exercises` tables (they only insert
`program_days` and `program_exercises`), so the result is the same every time.
Load it once. While there, give the inline matching rule a name and tests.
**No behaviour change.**

## Change

1. In `exercise-name-match.ts`, add and export
   `matchForPdfImport(name: string, candidates: MatchCandidate[]): MatchCandidate | null`
   holding exactly the logic now inline in the PDF loop:
   - `exact` = candidates whose `name.toLowerCase()` equals
     `name.toLowerCase()`, the one with most `workouts` first;
   - if there is an exact match with `workouts > 0`, return it;
   - otherwise `fuzzy = fuzzyMatchExercise(name, candidates)`; return `fuzzy`
     if it exists and `fuzzy.workouts > (exact?.workouts ?? 0)`;
   - otherwise return the exact match, or `null` when there is none.
   It must not reorder the caller's array (copy before sorting).
2. In `programs.ts`, call `loadMatchCandidates(db)` once, above
   `for (let dayIdx ...`, and replace the inline block with
   `const match = matchForPdfImport(pEx.name, allExercises);` and
   `exerciseId: match ? match.id : null`.
3. Do not touch `POST /programs/import-json`, `GET /programs/active`, or
   `fuzzyMatchExercise` / `normalizeExName` themselves.

## Tests (`exercise-name-match.test.ts`; write them against the current rule)

Candidates are `{ id, name, workouts }`.
- Exact name, different case, with history → that exercise.
- Exact name with history beats a normalized-equal exercise with more history
  (`"Barbell Bench Press"` 3 workouts vs `"Bench Press"` 50; importing
  `"barbell bench press"` → the 3-workout one).
- Exact name with 0 workouts, and a fuzzy match with history → the fuzzy one.
- Exact name with 0 workouts, fuzzy match also 0 → the exact one.
- No exact name, fuzzy match with history → the fuzzy one.
- No exact name, fuzzy match with 0 workouts → `null` (yes: today a PDF import
  never links to a never-logged exercise unless the name is exact).
- No match at all, empty candidate list, empty name → `null`.
- The candidate array order is unchanged after the call.

One guard test for `normalizeExName`, so nobody "fixes" the plural regexes
with whole-word boundaries: `"Hyperextensions"` → `"hyperextension"` and
`"Back Extensions"` → `"back extension"`. (The plurals are matched as
suffixes on purpose; `\bextensions\b` would stop matching the first.)

## Out of scope

- Making the PDF rule the same as the JSON import rule. That changes which
  exercise a program links to; see `draft-pdf-import-matching-rule.md`.
- A route-level test of `import-pdf` (needs a real PDF fixture).
- Wrapping the import in a transaction.

## Done when

- In `programs.ts`, `loadMatchCandidates(` appears once inside the
  `import-pdf` handler and it is above the `for` loops; the handler contains
  no `.toLowerCase()`.
- New tests pass; existing matcher and routine tests pass unchanged; check
  list green.
