# 36: Unit tests for lib/hr-samples.ts

## Goal

`packages/api/src/lib/hr-samples.ts` (99 lines, pure functions, no DB) has no
test file of its own. It is only reached through `routes/hr.test.ts`. Add
direct tests. Tests only.

## Scope

In: new `packages/api/src/lib/hr-samples.test.ts`, covering:
- `coerceBpm`: number (rounds, e.g. 145.6 gives 146); string with units
  ("145 count/min", "145 bpm", "145.0"); `NaN` / `Infinity` give null; an
  object, null, empty string, "abc" give null.
- `coerceMs`: epoch seconds and epoch milliseconds (the `> 1e12` cut);
  digit-only strings; ISO strings; a garbage string gives null; `NaN` gives
  null.
- `parseSamples`: CSV string (`time,bpm` lines, blank lines, CRLF, a line with
  no comma skipped); array of objects with each alias key (`t`, `date`,
  `startDate`, `start`, `time`, `timestamp` and `bpm`, `value`, `count`,
  `heartRate`, `hr`); array of `"time,bpm"` strings; `{ samples: ... }`
  wrapper (string and array); `null` entries skipped; bpm `0`, negative, and
  above 300 dropped; output sorted by time even when the input is not; `iso`
  equals `new Date(ms).toISOString()`.
- `downsample`: keeps the first sample per `DOWNSAMPLE_MS` window; a sample
  exactly 10 s after the last kept one is kept, 9.999 s is dropped; empty
  input gives `[]`.

Out: any change to `hr-samples.ts`, `routes/hr.ts`, or other tests.

## Rule if a test finds a bug

Do not fix it in this commit. Pin it with `it.fails('<what is wrong>', ...)`,
keep the expectation as the CORRECT behavior, and add one line to
`NIGHT_TODOS.md` (file, line, one sentence). Known suspect to check: the
`-?[\d.]+` match in `coerceBpm` reads "-5" and "1.2.3" oddly; record what it
does today, and pin only if the result is clearly wrong.

## Done when

New tests pass with `npx vitest run packages/api/src/lib/hr-samples.test.ts`,
then API tests, build and lint pass.
