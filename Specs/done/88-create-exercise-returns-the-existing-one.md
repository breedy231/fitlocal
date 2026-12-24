# 88: Creating an exercise that exists returns it, so a workout can start

No dependencies. Edits `packages/api/src/routes/exercises.ts` and adds one test
file. No web change.

## Goal

A program or routine day with an exercise the catalog does not know can always
be started.

## Today (API half reproduced, web half read)

`POST /exercises` with a name that already exists fails:

    POST /exercises {"name":"Test Unmatched Move"}  -> 201
    POST /exercises {"name":"Test Unmatched Move"}  -> {"error":"Constraint violation"}

Three places create every exercise without an id and then call
`/workouts/start`: the home page's quick start and, on the generate page, the
routine start and the program start. So starting fails when:

- one day lists the same unknown name twice. `GET /programs/active` for a day
  with "Zork Lift" twice returns `exerciseId: null` for both, and the page posts
  the name twice;
- the first try created the exercise and then `/workouts/start` failed. The
  page still holds the null id, so the retry posts the name again.

## Scope

1. In `POST /exercises`, look for a row whose `name` is exactly the one sent
   (the same comparison as the column's UNIQUE index). If there is one, return
   that row with **200** and change nothing in it, even when the body carries
   other muscles or equipment. Otherwise insert and return 201 as now.
2. Do not trim, ignore case or fuzzy match: that is a separate decision.
3. `PUT /exercises/:id` renaming to a taken name keeps its error.

## Tests

`packages/api/src/routes/exercises.create.test.ts` (temp DB and `migrate.js`,
like `routines.create.test.ts`; register the shared error handler from
`lib/http.ts`):
- A new name is 201. The same name again is 200 with the same id, and the table
  has one row for it (fails before).
- A second POST with other `primaryMuscles` returns the stored row unchanged.
- A name that differs only in case is a new row (201), as today.
- `PUT` to another exercise's name is still an error and changes nothing.
- `POST /workouts/start` with the same `exerciseId` twice is 201 with two
  exercises.

Out of scope: the start flow on the pages, duplicate cleanup.

## Done when

New tests fail before and pass after; build, API and web tests and
lint pass.
