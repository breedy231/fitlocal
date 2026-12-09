# 24: Exercise list columns must read tolerantly through Drizzle

Approved by Brendan 2026-12-07 as a no-visible-change cleanup. This is
follow-up to spec 05 (it left the Drizzle reads alone).

## The bug

`exercises.primary_muscles`, `secondary_muscles` and `equipment` are TEXT
columns holding JSON arrays. `packages/api/src/schema/index.ts:20-22` declares
them `text(..., { mode: 'json' })`. Drizzle's `mode: 'json'` decoder is a bare
`JSON.parse` with no guard. Every `db.select().from(schema.exercises)` (and
every `.returning()` on an insert or update of that table) runs it on all
three columns of every row it returns. Two failures:

1. **Malformed text throws, so the whole request 500s.** One bad row (for
   example `{bad`, which the raw-SQL paths already tolerate after spec 05) makes:
   - `GET /exercises` (`routes/exercises.ts:65`) 500 for the whole catalog, so
     the exercise pickers and search lose every exercise;
   - `GET /exercises/search` (`:68-78`) 500 for any query that matches the row;
   - `GET /exercises/:id` (`:82`) and `GET /exercises/:id/progression` (`:110`)
     500 for that exercise;
   - `PUT /exercises/:id` (`:102`): the UPDATE commits, then `.returning()`
     decodes the row and throws, so the client sees a 500 for a write that
     succeeded;
   - `GET /reports/exercise-progression` and `/reports/exercise-1rm-history`
     (`routes/reports.ts:395, 407, 555`): 500 when the row is the one asked for;
   - the Fitbod import (`routes/import.ts:54`) and the Obsidian import
     (`lib/obsidian-import-db.ts:39`) pre-cache the whole table with
     `.select().all()`, so one bad row 500s every import.
2. **Valid non-array JSON leaks through with the wrong type.** A stored
   `"chest"` or `{}` decodes to a string or object, is returned as
   `primaryMuscles`, and the web app calls `.join()`/`.length` on it
   (`web/src/lib/ExerciseDetail.svelte:169-172`).

Raw-SQL paths (`GET /workouts/:id`, `/generate-workout/replace`) already use
`parseStringList` from `packages/api/src/lib/json-list.ts` and return `[]`.
Only the Drizzle paths are fragile, and they disagree with the raw paths about
the same row.

## The fix

Fix it once, in the schema, so all eight call sites above are covered and none
of them changes. In `schema/index.ts`, replace `text(col, { mode: 'json' })` on
the three columns with a Drizzle `customType` (a small local helper, e.g.
`jsonStringList(name)`):

- `dataType()` returns `'text'` (no migration, no schema change).
- `toDriver(value: string[])` returns `JSON.stringify(value)`. This is exactly
  what `mode: 'json'` writes today, so stored text is byte-for-byte unchanged.
- `fromDriver(raw)` returns `parseStringList(raw)`.
- Keep `.$type<string[]>()` and `.default(sql\`'[]'\`)` so the inferred row and
  insert types stay `string[]`.

`schema/index.ts` importing from `lib/json-list.ts` is fine (it has no imports).
Confirm in a test that a SQL NULL column still reads as `null` (Drizzle skips
the decoder for NULL; if the installed version does not, return `null` for
`raw == null` in `fromDriver` so NULL keeps reading as `null`, which the shared
`Exercise` type allows).

Read rule after the change: valid array text reads as before; SQL NULL reads
`null` as before; anything unreadable (malformed, non-array JSON such as
`"chest"` / `{}` / `42`, or the text `null`) reads `[]`. Non-string array
items are dropped (same as `parseStringList`).

## Response shapes (must not change)

Pinned by the web types: `Exercise` in `packages/shared/src/exercises.ts`
(`primaryMuscles/secondaryMuscles/equipment: string[] | null`) and the
callers `web/src/lib/api.ts`, `ExerciseSearch.svelte`, `ExerciseDetail.svelte`,
`workout/AddExerciseSheet.svelte`, `workout/exercise-lookups.svelte.ts`,
`workout/exercise-ops.ts`, `routes/generate/+page.svelte`. Unchanged by this
spec, endpoint by endpoint:

| Endpoint | Shape today and after |
|---|---|
| `GET /exercises` | array of full exercise rows, camelCase keys, the three list fields as `string[]`, sorted by name |
| `GET /exercises/search?q=` | same row shape, max 20, `[]` when `q` is empty |
| `GET /exercises/:id` | one row, or 404 `{error}` |
| `POST /exercises` | 201 + row; the same stored text as before |
| `PUT /exercises/:id` | row, or 404 |
| `GET /exercises/:id/progression` | `computeProgression` output (reads `name` only) |
| `/reports/exercise-progression`, `/reports/exercise-1rm-history` | read `name` only; no shape change |
| `POST /import/fitbod`, Obsidian import | read `name`/`id` only; no shape change |

## Tests (write first, in a new `packages/api/src/routes/exercises.json-columns.test.ts`)

Use the `log-flow.test.ts` setup: temp `DATABASE_PATH`, `await import('../migrate.js')`,
register `exerciseRoutes`, `reportRoutes` and `importRoutes` on Fastify with
`applyErrorHandler`. Insert a bad row with raw SQL via `sqlite`
(`INSERT INTO exercises (name, primary_muscles, secondary_muscles, equipment)
VALUES (?, '{bad', '"chest"', '[1,"barbell"]')`).

Reproducer, must FAIL (500) on current main:
1. `GET /exercises` is 200 and contains the bad row with `primaryMuscles: []`,
   `secondaryMuscles: []`, `equipment: ['barbell']`.
2. `GET /exercises/search?q=<its name>` is 200 with the same values.
3. `GET /exercises/:id` and `/exercises/:id/progression` are 200.
4. `PUT /exercises/:id` with `{ restSeconds: 90 }` on the bad row is 200, and
   the new `rest_seconds` is stored.
5. `POST /import/fitbod` with a one-row CSV for an unrelated exercise (look at
   `import.ts` for the column header names) is 200 while the bad row exists.

Shape pins, must PASS before and after:
6. A good row (`["chest","triceps"]`, `[]`, `["barbell"]`) returns those exact
   arrays from `GET /exercises`, `/search`, `/:id`.
7. A row inserted with raw SQL `NULL` in the three columns returns `null` for
   each (not `[]`), and the full key set equals
   `id, name, primaryMuscles, secondaryMuscles, equipment, movementType,
   description, imageUrl, wgerId, restSeconds`.
8. Stored text is unchanged on write: `POST /exercises` with
   `{ name, primaryMuscles: ['chest'], equipment: ['barbell'] }`, then
   `SELECT primary_muscles, secondary_muscles, equipment` via `sqlite` gives
   exactly `'["chest"]'`, `'[]'`, `'["barbell"]'`. A `PUT` with
   `{ primaryMuscles: ['back'] }` stores exactly `'["back"]'`; a `PUT` with
   `{ equipment: null }` stores SQL NULL and reads back `null`.
9. `POST` returns 201 with the three fields as arrays, as before.

## Out of scope

- Any data repair of existing rows, any migration, any schema change.
- The raw-SQL readers (`workouts.ts`, `generate.ts`), `lib/generator.ts`
  `parseEquip`, `lib/injury.ts`, `lib/assistant/`.
- Other tables' `mode: 'json'` columns, if any: leave them.
- Request validation (`createExerciseBody` / `updateExerciseBody`), including
  the fact that `POST` accepts `null` lists.
- Web code. No web change should be needed; if one seems needed, stop and note it.
- When done, delete the Drizzle `mode: 'json'` line from `NIGHT_TODOS.md` (spec 21 deliberately left it for this spec).

## Done when

- All new tests pass; items 1-5 are shown to fail on unmodified main first.
- `git grep -n "mode: 'json'" -- packages/api/src/schema` finds nothing for the
  three exercise columns.
- No file other than `schema/index.ts`, the new test file, and (only if needed)
  `lib/json-list.ts` changed.
- Full check list from NIGHT_SHIFT.md green (build shared, `npm run build`,
  api and web tests, lint).
