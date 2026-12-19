# 64: Program JSON import is validated like routine import, and all-or-nothing

No dependencies.

## Goal

`POST /programs/import-json` (`routes/programs.ts`) has two real faults:
1. Its schema only checks `name` and that `days` is a non-empty array. A day
   whose exercise has no `name` (or a non-string one) reaches
   `fuzzyMatchExercise(pEx.name, ...)`, which calls `name.toLowerCase()` and
   throws. The route answers 500.
2. The program, day and exercise rows are inserted one by one with no
   transaction. When the throw above happens on the second day, the program
   row and the first day stay in the database: an unusable half-program shows
   up in `GET /programs`.

The routine import (`routes/routines.ts`, `importRoutineJsonBody`) already does
this properly: name must contain a non-space character, each item requires a
`name`, and unknown fields are allowed. Match it.

## Scope

In, `packages/api/src/routes/programs.ts`:
1. Tighten `importProgramJsonBody` (keep `additionalProperties: true` at every
   level; the comment above it says why):
   - `name`: `minLength: 1, pattern: '\\S'`; the handler stores the trimmed name.
   - each `days` item: `type: 'object'`, optional `exercises` as an array whose
     items are objects with `required: ['name']`, `name` a string with
     `minLength: 1, pattern: '\\S'`, optional `sets` an integer with
     `minimum: 1`, optional `reps` a string, optional `restSeconds` an integer
     with `minimum: 0`.
   Bad input answers 400 (Fastify's default), and nothing is written.
2. Wrap the inserts in `/programs/import-json` in one `db.transaction((tx) => { ... })`
   (see `routes/import.ts:72` for the pattern; use `tx` for the inserts and
   return what the response needs). If anything inside throws, no row remains.
   Do not change the response shape (201 with `id`, `name`, `daysImported`,
   `exercisesImported`).
3. Leave `/programs/import-pdf` as it is (it needs the `pdftotext` binary).

Tests (API, Vitest), new file `routes/programs.import-json.test.ts`. Follow
`routes/programs.active.test.ts` for setup (throwaway `DATABASE_PATH`, run
`migrate.js`, register `programRoutes` on Fastify, `app.inject`):
- A valid two-day file: 201, counts right, `GET /programs/:id` returns the days
  and exercises in order; an exercise whose name matches a seeded exercise gets
  its `exerciseId`, an unknown name gets null.
- A file whose second day has an exercise without `name`: 400, and
  `GET /programs` is still empty (nothing was written).
- A file with `name: "   "` is 400; a day exercise with `name: ""` is 400;
  `sets: 0` is 400.
- A file with extra unknown fields (top level, day and exercise) is accepted.
- Atomicity: mock `../lib/exercise-name-match.js` with `vi.mock` (keep the real
  exports via `importOriginal`) so `fuzzyMatchExercise` throws for one chosen
  exercise name. Import a two-day file where that name is in the second day.
  Assert status 500 and zero rows in `programs`, `program_days` and
  `program_exercises` afterwards. Put this test in its own describe block (or
  file) so the mock does not affect the other cases.

Out: PDF import, export, the web, changing matching rules.

## Done when

Tests, build, lint pass.
