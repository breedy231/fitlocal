# 17: A variant lift never borrows another lift's history

## Goal

Brendan's rule (decided 2026-12-07): different lifts keep separate history even
when their names overlap.
- "Romanian Deadlift" must NOT link to "Deadlift". Today it does:
  `findBestMatch` in `packages/api/src/lib/exercise-name-match.ts` lets a fuzzy
  match through when either name has fewer than two words (`enoughShared`), and
  one shared word out of two gives score 0.5.
- "Overhead Press" must NOT link to "Military Press". Spec 12 already stopped
  this. Pin it so nobody "fixes" it back with a synonym table. No synonym table.

## Scope

In:
- `exercise-name-match.ts`: a one-word name and a longer name link only by
  exact normalized match, never by fuzzy overlap. Keep everything else in the
  fuzzy rule.
- Tests in the matcher's test file.

Out: `matchForPdfImport` rules beyond what follows from the shared change; the
plural-normalization bug in NIGHT_TODOS (separate spec); any DB data.

## Behavior (table test, both directions where it makes sense)

| name | candidates include | links to |
|---|---|---|
| Romanian Deadlift | Deadlift | nothing (unless an exact "Romanian Deadlift" exists) |
| Deadlift | Romanian Deadlift | nothing |
| Overhead Press | Military Press | nothing |
| Deadlift | Deadlift | Deadlift (exact still works) |
| Bench Press | Barbell Bench Press | Barbell Bench Press (two shared words, unchanged) |
| Squat | Back Squat | nothing |

The tests for rows 1, 2 and 6 must fail before the change.

## Done when

- Table test passes. All existing matcher, routine-import and program-import
  tests still pass. Any existing test you have to change is listed in the
  report with why.
- Remove the two NIGHT_TODOS lines about Overhead/Military Press and
  Romanian Deadlift: both are decided.
