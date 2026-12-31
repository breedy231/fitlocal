# a21: Routine text "Squat - 3x10" saves the name "Squat"

No dependencies. Edits `packages/api/src/routes/routines.ts` and
`routes/routines.create.test.ts`.

## Goal

A separator between the name and the sets is not saved as part of the name, where
it also spoils exercise matching.

## Today (read in the code)

`parseRoutineLine` returns `Squat -` for `Squat - 3x10` and `- Squat` for
`3x10 - Squat`.

## Scope

Only when `PREFIX_LINE` or `SUFFIX_LINE` matched:

1. Suffix form: strip a trailing hyphen, en dash or em dash that has a space before
   it, or a trailing colon.
2. Prefix form: strip a leading hyphen, en dash, em dash or colon followed by a
   space.
3. If nothing is left of the name, treat the line as not matched (bare name, as the
   existing keyword-only guard does).

A line with no sets x reps is not touched. Hyphens inside names ("T-Bar Row",
"Pull-Up") stay.

Stored data: only routines created after this change. **Existing routines are not
read or rewritten.** JSON import is not changed.

## Tests

- `Squat - 3x10`, `Squat: 3x10`, `3x10 - Squat`, `3x8-12 – Squat` all save `Squat`
  with the right sets and reps (fail before).
- `T-Bar Row 3x10`, `3x10 T-Bar Row`, `Pull-Up - 3x8` keep their hyphens.
- A bare line `Squat -` is saved as typed, as today.
- The existing routine tests pass unchanged.

## Done when

New tests fail before and pass after; the check list in `NIGHT_SHIFT.md` passes.
