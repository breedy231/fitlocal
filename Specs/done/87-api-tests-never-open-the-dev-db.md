# 87: API tests never open the real dev database

No dependencies. Edits `packages/api/vitest.config.ts`, adds
`packages/api/test-setup.ts` and one test.

## Goal

Running the API tests in the main checkout must not touch `fitlocal.db`, which
holds real workout data there.

## Today (reproduced)

`packages/api/src/db.ts` opens `../../../fitlocal.db` when `DATABASE_PATH` is not
set, and switches it to WAL mode. Six test files import a module that imports
`db.js` and never set `DATABASE_PATH`. In a checkout with no database file, each
of these, run alone, creates `fitlocal.db` in the repo root:

- `src/lib/generator.cut-runs.test.ts`
- `src/lib/generator.test.ts`
- `src/lib/injury.test.ts`
- `src/lib/negative-weight.progression.test.ts`
- `src/lib/progression.test.ts`
- `src/lib/training-mode.test.ts`

They run their queries on their own databases, so no lost data is known. But
they hold the real file open, and one wrong import would write to it.

## Scope

1. `packages/api/test-setup.ts` (outside `src`, so `tsc` does not build it):
   make a temp folder with `fs.mkdtempSync`, set `process.env.DATABASE_PATH` to
   `default.db` inside it, and remove the folder in `afterAll`. Always set the
   variable, even when the shell already has one: a shell value could be the
   real file.
2. `vitest.config.ts`: `setupFiles: ['./test-setup.ts']`.
3. Do not edit the six files or `db.ts`. Tests that set their own path in
   `beforeAll` still win, because that runs later.

I tried this on the current commit: all 92 files and 1749 tests pass, and no
`fitlocal.db` appears.

## Tests

`packages/api/src/db.test-path.test.ts`: import `./db.js` without setting
`DATABASE_PATH`; the file name reported by `sqlite.name` is under `os.tmpdir()`
(resolve both with `fs.realpathSync`) and is not `<repo root>/fitlocal.db`.
Fails before, passes after.

By hand: in the clone, with no `fitlocal.db` in the root, run the whole API
suite and check that the file still does not exist.

Out of scope: `db.ts` defaults, the dev server, web tests.

## Done when

The new test fails before and passes after; the suite leaves no `fitlocal.db`;
build, API and web tests and
lint pass.
