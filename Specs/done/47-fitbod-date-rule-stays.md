# 47: The Fitbod import keeps its date rule; close the open question

## Goal

`routes/import.ts` files a Fitbod row under the text before the first space
of its Date column. If an export writes that column in UTC, a Chicago evening
session lands on the next day. This was left as
`it.todo('decide which day a row with a UTC offset in its Date column belongs to')`
in `routes/import.fitbod.test.ts`, waiting for a real export to look at.

No real export exists any more (searched 2026-12-13; the file the first
import read is gone). The history is already imported under the current rule
and the import dedupes by date, so changing the rule would duplicate sessions
on any re-import. Brendan's decision (2026-12-13): leave the rule as it is.

## Scope

In:
- `routes/import.fitbod.test.ts`: replace the `it.todo` with a real test
  that pins today's behaviour for a row whose Date has a UTC offset
  (`2025-03-09 23:40:00 +0000` is filed under `2025-03-09`), and a comment
  with the reason above in two or three lines.
- A one-line comment at the date parse in `routes/import.ts` pointing at
  that test.

Out: any change to how the date is parsed or how the import dedupes.

## Done when

Tests, build and lint pass.
