# 51: `coerceBpm` rejects a malformed number like "1.2.3"

## Goal

`coerceBpm` in `packages/api/src/lib/hr-samples.ts` matches `/-?[\d.]+/`, so the
string `"1.2.3"` is read as 1.2 and stored as 1 bpm. A garbled value from an iOS
Shortcut becomes a plausible, wrong heart rate. It is pinned as
`it.fails('returns null for a malformed number like "1.2.3"')` in
`hr-samples.test.ts`.

## Scope

In:
- Change the match so only a well-formed number is taken: optional minus, digits,
  at most one decimal part, e.g. `/-?\d+(?:\.\d+)?|-?\.\d+/`. Take the first
  well-formed number in the string.
- Keep today's results for: `"145"`, `"145.0"`, `"145 bpm"`, `"145 count/min"`,
  `"-5"` (still -5; callers filter), `"120-130"` (first group, 120), numbers
  (rounded), non-finite numbers (null), non-strings (null).
- `"1.2.3"` returns `null`. Decide the same for `"1..2"`; add cases for both.
- Change the `it.fails` to `it`. Add the cases above to `hr-samples.test.ts`.
- Check callers (`parseSamples` and the routes using `coerceBpm`): a null bpm
  already drops the row; confirm with one `parseSamples` test that a row with a
  malformed bpm is dropped and the others stay.

Out: `coerceMs`, downsampling, the routes' response shape.

## Done when

API tests, build, lint pass.
