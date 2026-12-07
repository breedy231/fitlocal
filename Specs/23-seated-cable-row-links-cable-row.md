# 23: Strip every leading equipment/position word, so "Seated Cable Row" links to "Cable Row"

## Goal

Brendan (2026-12-07): "Cable Row" and "Seated Cable Row" are the same lift and
must share history. Today they don't: `normalizeExName` in
`packages/api/src/lib/exercise-name-match.ts` strips only ONE leading prefix
word (the `^(barbell|dumbbell|cable|...|seated|standing|weighted)\s+` replace
runs once because of the `^` anchor), so "Seated Cable Row" -> "cable row"
while "Cable Row" -> "row". Since spec 17 a one-word name links only by exact
normalized match, so they no longer link.

Also decided the same day, and must stay true: different lifts never link.
"Dumbbell Curl" vs "Hammer Curl", "Upright Row" vs "Seated Row", "Romanian
Deadlift" vs "Deadlift", "Overhead Press" vs "Military Press" all stay unlinked.

## Scope

In:
- `normalizeExName`: strip leading prefix words repeatedly (loop until nothing
  changes), using the same prefix list. No new words in the list.
- Its tests.

Out: the fuzzy rule from spec 17, the plural replaces (NIGHT_TODOS item),
matchForPdfImport's own rules, any DB data.

## Behavior (table test)

| a | b | link? |
|---|---|---|
| Seated Cable Row | Cable Row | yes |
| Cable Row | Seated Cable Row | yes |
| Standing Cable Row | Cable Row | yes |
| Seated Cable Row | Upright Row | no |
| Dumbbell Curl | Hammer Curl | no |
| Upright Row | Seated Row | no |
| Romanian Deadlift | Deadlift | no |
| Overhead Press | Military Press | no |

Plus `normalizeExName('Seated Cable Row') === 'row'` and
`normalizeExName('Smith Machine Seated Calf Raise')` keeps "calf raise".

## Blast radius

Normalize every name in `scripts/muscle-backfill/names.json` (the catalogue,
381 names) before and after. List in the report every name whose normalized
form changes, and every pair of names that newly normalize to the same string
(those now link). If any newly-linked pair looks like two different lifts,
don't guess: put it under NEEDS INPUT, and still commit the change only if
"Seated Cable Row"/"Cable Row" is the only new pair; otherwise stop and report.

## Done when

- The table test passes; rows 1-3 fail before the change. Existing matcher,
  routine-import and program-import tests pass.
- Build and API tests pass.
