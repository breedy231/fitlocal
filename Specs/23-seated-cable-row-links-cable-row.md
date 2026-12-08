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

## Newly linked pairs: decided (Brendan, 2026-12-08)

The 2026-12-07 run found these extra links from the repeated strip. Brendan
confirmed all of them are the same lift and must link:

| a | b |
|---|---|
| Barbell Curl | Seated Dumbbell Curl |
| Barbell Shoulder Press / Dumbbell Shoulder Press / Machine Shoulder Press | Standing Dumbbell Shoulder Press |
| Calf Raise / Seated Calf Raise Machine | Seated Dumbbell Calf Raise |
| Dumbbell Rear Delt Raise | Seated Dumbbell Rear Delt Raise |

Add each pair above to the table test as "yes".

Note: "Seated Cable Row" is not in `scripts/muscle-backfill/names.json`. Do
not add it there (out of scope); the table test covers it.

## Blast radius

Normalize every name in `scripts/muscle-backfill/names.json` (the catalogue)
before and after. List in the report every name whose normalized form changes,
and every pair of names that newly normalize to the same string. Pairs in the
table above are expected. If any OTHER newly-linked pair appears, don't guess:
stop, commit nothing, and list it under NEEDS INPUT.

Prior work: `stash@{0}` in `~/night-shift-work/fitlocal-2026-12-07` has the
2026-12-07 attempt, if that clone still exists. Reuse is optional.

## Done when

- The table test passes; rows 1-3 fail before the change. Existing matcher,
  routine-import and program-import tests pass.
- Build and API tests pass.
