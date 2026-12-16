# 53: The "Day N" fallback in the PDF parser reads the rows

Do spec 52 first (same file, same test file).

## Goal

`parseMASText` in `packages/api/src/lib/pdf-parser.ts` falls back to "Day N"
markers as table starts when there are no `Exercise/Sets/Reps` headers. The row
loop then begins AT the "Day N" line, and the first check in the loop
(`if (DAY_LABEL.test(line) && !exercises.length) break;`) stops on it, so no day
is ever parsed. Pinned as
`it.fails('falls back to "Day N" markers when there are no table headers')` in
`pdf-parser.test.ts`.

## Scope

In:
- In the fallback, start each table at the line after the "Day N" marker (or skip
  a leading marker in the row loop). The `break` is meant for the day-label list
  at the bottom of a header-style PDF; keep that case working. The existing test
  `pairs day labels to table index...` and every other test stays green.
- Day names in the fallback: `Day 1`, `Day 2` (what the pinned test expects).
- Change the `it.fails` to `it`. Add: a fallback text where the last day is
  followed by a trailing label block still yields the days with rows only; a
  fallback day with no recognisable rows is omitted (as today for tables).

Out: header-style parsing, rest parsing, any change to how day names are
collected for header-style PDFs.

## Done when

API tests, build, lint pass.
