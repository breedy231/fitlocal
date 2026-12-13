# 37: Tests for the program PDF parser

## Goal

`packages/api/src/lib/pdf-parser.ts` (249 lines, used by
`POST /programs/import-pdf`) has no tests. `parseMASPdf(buffer)` shells out to
`pdftotext`, which is not in the test sandbox, so the line-parsing logic can
not be reached. Split out the pure part, then test it.

## Scope

In:
- Move everything in `parseMASPdf` after the `pdftotext` call into an exported
  `parseMASText(text: string): ParsedProgram`. `parseMASPdf` keeps the temp
  file and `execSync`, then returns `parseMASText(text)`. This is a pure move:
  no behavior change, no renamed types.
- New `packages/api/src/lib/pdf-parser.test.ts` that feeds `parseMASText`
  hand-written text shaped like `pdftotext` output of a Muscle and Strength
  program. Do not use real program text; invent exercise names. Cover:
  - metadata: `Link to Workout:`, `Days Per Week: 4`, `Program Duration: 8
    Weeks`; title is the first non-boilerplate line over 5 characters, and the
    description is the next line only if it is over 20 characters;
  - one table (`Exercise`, `Sets`, `Reps` headers) with rows name / sets /
    reps; rep range "8 - 10" and "8–10" (en dash); `AMRAP`; a duration like
    "60 sec"; a rest value giving `restSeconds` (last number wins, "N/A" gives
    null);
  - an exercise name continued on the next line in parentheses;
  - a trailing `*` on the name gives notes "Back-off set: 20% less weight" and
    the `*` is removed; a line starting with `*` (a footnote) is skipped;
  - two tables where the second has only `Sets` / `Reps` headers, and day
    names taken from `Day N` plus a split label ("Day 1 — Upper A");
  - no table headers: falls back to `Day N` markers;
  - a table with no parseable rows produces no day; sets missing gives no
    exercise; missing reps defaults to "10".
- A test that `parseMASPdf` is still exported (a type-level check is enough).
  Do not shell out to `pdftotext` in tests.

Out: changing parsing rules, the route, or the Obsidian/routine parsers.

## Rule if a test finds a bug

Do not fix it here. Pin it with `it.fails(...)` (expectation = correct
behavior) and log one line in `NIGHT_TODOS.md`. Likely suspects: day names
paired to tables by index when counts differ; `/^AMRAP|AMQRAP$/i` anchoring.

## Done when

New tests pass, existing programs tests pass, build and lint pass. The diff in
`pdf-parser.ts` is a move only.
