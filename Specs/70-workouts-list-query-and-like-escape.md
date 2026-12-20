# 70: Bad `limit`/`offset` on the workout list, and `%` in a search, behave

No dependencies.

## Goal

Three real faults in how list and search routes read their query string
(confirmed against SQLite: `LIMIT NaN` throws "datatype mismatch"; a negative
`LIMIT` means "no limit"; `LIKE '%%%'` matches everything):
1. `GET /workouts` (`routes/workouts.ts:147-150`) does
   `parseInt(req.query.limit || '50')` with no validation. `?limit=abc` gives NaN,
   the query throws and the API answers 500. `?limit=-1` passes the `Math.min(…, 200)`
   cap, SQLite reads a negative limit as unlimited, and every workout is returned.
   `?offset=abc` is a 500 too, `?offset=-5` is silently treated as 0.
2. `GET /workouts?exerciseName=` (line ~160) and `GET /exercises/search?q=`
   (`routes/exercises.ts:71-80`) splice the user's text into a `LIKE` pattern. A
   search for `%` or `_` matches every exercise (`_` matches any one letter, so
   `a_b` finds "axb").

## Scope

In:
1. `GET /workouts`: add a `querystring` schema: `limit` integer 1 to 200
   (default 50 when absent), `offset` integer 0 or more, `detail` and
   `exerciseName` strings. Keep `additionalProperties` permissive (cache-busting
   params like `?_=123` must still work: Fastify's default strips unknown keys,
   which is fine; do NOT set `additionalProperties: false`). Invalid values give the
   standard 400. A `limit` above 200 is a 400 too (the web only ever sends `limit=5`; checked).
2. Add a small helper `likeContains(text)` in `packages/api/src/lib/http.ts` (or a
   new `lib/sql-like.ts`) that escapes `\`, `%` and `_` with a backslash and wraps
   the text in `%...%`. Use it in both places and add `ESCAPE '\'` to the SQL
   (`sql` template for workouts; for drizzle use
   `sql\`${schema.exercises.name} LIKE ${pattern} ESCAPE '\\'\``).
3. Behaviour that must not change: matching is still case-insensitive substring,
   the 20-row cap on search, ordering, an empty `q` returning `[]`.

Tests:
- Unit test for `likeContains` (`lib/` test file): plain text, `%`, `_`, `\`, empty string.
- Route tests (follow `routes/workouts.test.ts` for setup): `limit=abc`,
  `limit=0`, `limit=-1`, `limit=201`, `offset=-1`, `offset=x` are all 400 and
  nothing is returned from the DB; `limit=2&offset=1` pages correctly over 4
  seeded workouts (newest first); no params still gives up to 50.
- `exerciseName=%` and `q=%` return `[]` when no exercise name contains a literal
  `%`; `q=_` likewise; a seeded "Smith 50%_Press" is found by `q=50%`.

Out: `/exercises` list, the web search box, other LIKE users (there are none
elsewhere in routes at the time of writing; check with grep and mention any in the
commit message).

## Done when

API tests, build, lint pass.
