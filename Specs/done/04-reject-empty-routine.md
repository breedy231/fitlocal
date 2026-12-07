# 04: POST /routines rejects a routine with no exercises

## Goal

`POST /routines` (`packages/api/src/routes/routines.ts`) takes
`{ name, text }` and turns each non-blank line of `text` into an exercise. The
body schema only requires `text` to have `minLength: 1`, so `"\n"` or `"   "`
passes, the line filter leaves nothing, and a routine with `exercises: []` is
saved (201). Decided by Brendan: this must be rejected.

Independent of PR #143. It works whether or not that PR is on main.

## Behaviour wanted

In the `POST /routines` handler, right after

```ts
const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
```

if `lines.length === 0`, return
`400 { error: 'A routine needs at least one exercise. Put one exercise name per line.' }`
and write nothing. Do this check before the exercise-candidates query (move the
`lines` statement above it), so a rejected request does no DB work.

Everything else about the route stays the same, including the 201 response
shape and how names are matched.

## Other write paths (checked; nothing to change)

- There is no `PUT` or `PATCH` route for routines. The only routes are
  `GET /routines`, `GET /routines/:id`, `POST /routines`,
  `DELETE /routines/:id`, and (only once PR #143 is on main)
  `GET /routines/:id/export` and `POST /routines/import-json`. Nothing can
  empty an existing routine. If you find an update route that this spec does
  not list, stop and add a line to `NIGHT_TODOS.md` instead of guessing.
- `POST /routines/import-json` (PR #143) already rejects an empty list through
  its schema (`exercises: minItems 1`). Leave it alone.
- The web form (`packages/web/src/routes/routines/+page.svelte`,
  `createRoutine`) already refuses blank text and already shows the server's
  error message in a toast. No UI change.

## Out of scope

- Existing zero-exercise routines in the database stay as they are. No
  migration, no cleanup, no change to `GET` for them.
- Whitespace-only `name`, lines that are only a sets×reps token (`"3x10"`), or
  any other validation of what a line contains.
- Changing `createRoutineBody` (the check lives in the handler because it
  depends on the parsed lines, not on the raw string).

## Tests (write first, see them fail, then fix)

New file `packages/api/src/routes/routines.create.test.ts`. Set it up the way
`packages/api/src/routes/log-flow.test.ts` does: temp `DATABASE_PATH`, import
`../migrate.js`, then `../db.js`, `applyErrorHandler`, register
`routineRoutes`, delete the temp DB files in `afterAll`.

- `text: "\n"` → 400 with the message above; `SELECT COUNT(*) FROM routines`
  unchanged.
- Same for `"   "`, `"\n\n \t \n"`, and `"\r\n"`.
- `text: ""` → still 400 (already rejected by the schema; just pin that it is
  a 400).
- `text: "Bench Press"` → 201, one exercise, `targetSets` 3, `targetReps` "10".
- `text: "\n\nBench Press\n\n3x8 Squat\n"` → 201, two exercises in order;
  blank lines are ignored, not rejected.
- A routine row inserted directly with `exercises = '[]'` is still returned by
  `GET /routines` and `GET /routines/:id` (200): old empty routines are left
  alone.

## Done when

The tests above pass, the first two groups failed before the fix, check list
green.
