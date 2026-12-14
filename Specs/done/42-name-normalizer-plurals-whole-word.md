# 42: Exercise name plurals only change whole words

## Goal

`normalizeExName` in `packages/api/src/lib/exercise-name-match.ts:34-40`
singularizes with replaces that have no word boundary
(`/rows/g`, `/presses/g`, `/curls/g`, `/squats/g`, `/raises/g`,
`/extensions/g`, `/deadlifts/g`). They also rewrite the inside of a longer
word, for example "rows" inside "arrows" or "crows". The normalized name is
what links a program or routine row to a catalog exercise, so a wrong rewrite
can break or fake a match.

## Scope

In:
- Add `\b` on both sides of six of the seven patterns (`rows`, `presses`,
  `curls`, `squats`, `raises`, `deadlifts`), e.g. `/\brows\b/g`. Keep the
  order and the replacements.
- `extensions` stays a suffix match with no `\b` (Brendan, 2026-12-13):
  "Hyperextensions" must still become "hyperextension", as
  `exercise-name-match.test.ts` "singularizes inside a longer word" expects.
  That test stays unchanged. Add a comment on the pattern saying why it
  differs from the other six.
- Tests in `packages/api/src/lib/exercise-name-match.test.ts`:
  - unchanged results for every plural already tested ("Squats", "Lateral
    Raises", "Deadlifts", "Bicep Curls", "Leg Extensions", "Overhead Presses",
    "Cable Rows");
  - a plural inside a hyphenated or slashed name still singularizes
    ("Dumbbell Bench-Presses" gives "bench-press", "Rows/Curls" gives
    "row/curl");
  - a longer word that merely contains one is left alone (use made-up words
    such as "Zrows Test" staying "zrows test", and "Compresses" staying
    "compresses"). Do not use a word ending in
    "extensions" for this case.
- Delete the NIGHT_TODOS.md line that starts
  `- packages/api/src/lib/exercise-name-match.ts:34-40`.

Out: adding new plurals, other normalization rules, the scoring in
`fuzzyMatchExercise`.

## Done when

All existing name-match tests pass unchanged, new tests pass, and the
`generator`, `programs` and `routines` tests that use matching still pass.
Build and lint pass.
