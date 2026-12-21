# 75: Every `GET /…/:id` rejects a non-numeric id, and a program import keeps `restSeconds: 0`

No dependencies. Follow-up to the `idParams` work in `lib/http.ts`.

## Goal

1. These GET routes read the id with `parseInt` and no params schema, so
   `/programs/3abc` serves program 3 and `/exercises/xyz` is a 404 where a 400 is
   right (the PUT/DELETE routes beside them already use `idParams`):
   `routes/programs.ts:64` (`GET /programs/:id`) and `:156` (`/programs/:id/export`);
   `routes/exercises.ts:41` (`/exercises/:id/last-performance`), `:82`
   (`/exercises/:id`), `:110` (`/exercises/:id/progression`);
   `routes/workouts.ts:225` (`GET /workouts/:id`); `routes/hr.ts:105`
   (`GET /workouts/:id/hr`).
   (Routines are covered by spec 72; leave that file alone.)
2. `POST /programs/import-json` stores `restSeconds: 0` as null
   (`routes/programs.ts:237`, `pEx.restSeconds || null`) although the schema
   (spec 64) accepts 0 as a valid value. `sets` can't be 0 (minimum 1) and
   `reps` of `''` should stay null, so only `restSeconds` changes.

## Scope

In:
1. Add `schema: { params: idParams }` to the seven routes above (merge with any
   `querystring` schema a route already has; do not drop one). `idParams` is already
   imported in `programs.ts`, `exercises.ts` and `workouts.ts`; import it in `hr.ts`
   from `'../lib/http.js'`. Static routes such as `GET /workouts/export` must keep
   working (a static path beats `:id`); add a test that proves it.
2. `restSeconds: pEx.restSeconds ?? null` on the line above. An exported program
   with `restSeconds: null` still imports as null; 0 now imports as 0.

Tests (extend the nearest existing file for each route; setup as already there):
- Each of the seven routes answers 400 for `/…/abc` and `/…/3abc`, and still 200
  (or the normal 404 for a missing row) for a numeric id.
- `GET /workouts/export` still answers 200 (not 400).
- Import a program JSON with `restSeconds` 0, 90 and null on three exercises
  (`routes/programs.import-json.test.ts`): stored values are 0, 90 and null, and
  `GET /programs/:id/export` shows them back.

Out: DELETE of an unknown id (stays 204), the web, other routes.

## Done when

API tests, build, lint pass.
