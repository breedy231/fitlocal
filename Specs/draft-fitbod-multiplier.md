# Draft: Should the Fitbod import keep the `multiplier` column?

**Status: draft (not ready).** Needs an answer from Brendan. Found while writing
spec a05.

## The question

The Fitbod CSV has a `multiplier` column. `routes/import.ts` declares it and never
stores it, so every imported set gets 1. Volume is reps x weight x multiplier.
Sets logged in the app also use 1. Should a Fitbod value of 2 count double?

## Options

1. Keep 1. Imported and logged volume stay comparable.
2. Store it for future imports. Volume for those days is higher than for the same
   lift logged in the app; days already imported do not change.

## Recommendation

Option 1, and remove the unused field from the row type. Nothing is decided until
you answer.
