# 52: A PDF rest time in minutes is not stored as seconds

## Goal

`parseRestSeconds` in `packages/api/src/lib/pdf-parser.ts` takes the last number
in the cell and ignores the unit, so `"2 min"` becomes 2 seconds. Pinned as
`it.fails('reads "2 min" rest as 120 seconds')` in `pdf-parser.test.ts`.

## Scope

In:
- Read the unit after the number: `min`, `mins`, `minute(s)`, `m` after a number
  mean x60; `sec`, `secs`, `second(s)`, `s`, or no unit mean seconds (today's
  behaviour for `"60 sec"` and `"90"` stays).
- Keep: empty or `"N/A"` returns null; no digits returns null; a range or a pair
  like `"60-90 sec"` still takes the last number (90 s), `"1-2 min"` becomes 120.
- A fraction such as `"1.5 min"` becomes 90 (round to whole seconds); today it
  would read 5, so pin that.
- Change the `it.fails` to `it` and add tests for the cases above through
  `parseMASText`, as the existing tests do.
- `DURATION_PATTERN` and the row parsing do not change unless a test shows the
  rest cell is cut before the unit; if so, fix only that.

Out: sets/reps parsing, the "Day N" fallback (spec 53), the import route.

## Done when

API tests, build, lint pass.
