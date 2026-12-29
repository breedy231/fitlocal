# a01: A test run from the repo root never opens the dev database

No dependencies. Adds `vitest.config.ts` at the repo root. Finishes spec 87.

## Goal

The single-file command in `CLAUDE.md` and `NIGHT_SHIFT.md`
(`npx vitest run packages/api/src/...`) must not touch `fitlocal.db`, which holds
real data in the main checkout.

## Today (reproduced)

`packages/api/vitest.config.ts` (with `setupFiles: ['./test-setup.ts']`) is only
read when vitest starts in `packages/api`. From the root, vitest finds no config,
skips the setup file, and `npx vitest run packages/api/src/lib/injury.test.ts`
creates `<repo>/fitlocal.db`.

## Scope

1. Root `vitest.config.ts`:
   `defineConfig({ test: { projects: ['packages/api', 'packages/web'] } })`.
2. Remove the `NIGHT_TODOS.md` line that begins `vitest.config.ts (packages/api)`.

I tried this file: from the root, one API file and `packages/web/src/lib/api.test.ts`
both pass and no `fitlocal.db` appears; `npm run test:run -w packages/api` still
passes (96 files).

## Tests

No new test. The check is, in the clone, with no `fitlocal.db` in the root:
`npx vitest run packages/api/src/db.test-path.test.ts` passes (it fails without
the config) and `npx vitest run packages/api/src/lib/injury.test.ts` leaves no
`fitlocal.db`. Do not run these before adding the config.

Out of scope: running the whole suite from the root (many web tests fail that
way; the check list uses `-w`), `db.ts` defaults, `package.json` scripts.

## Done when

Both commands behave as above; build, API and web tests and lint pass.
