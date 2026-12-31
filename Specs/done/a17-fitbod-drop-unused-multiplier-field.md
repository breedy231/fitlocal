# a17: Fitbod import: drop the unused multiplier field

No dependencies. Decided: imported sets keep a multiplier of 1.

## Goal

`FitbodRow` in `packages/api/src/routes/import.ts` declares `multiplier: string`,
which nothing reads. It suggests the value is imported when it is not.

## Scope

1. Remove that one field from the `FitbodRow` interface and add a short comment
   that the CSV's `multiplier` is not imported on purpose.

**Do not touch the `multiplier` column** of the `sets` table, its schema, its
default, or any code that reads or writes it. Many stored sets use values other
than 1. No migration.

## Tests

In `import.fitbod.test.ts`: a row whose CSV `multiplier` is 2 imports, and the
stored set has `multiplier` 1. This passes today; it pins the decision.

## Done when

The check list in `NIGHT_SHIFT.md` passes; the diff outside tests is in
`routes/import.ts` only.
