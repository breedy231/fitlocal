# Night shift: fitlocal

Repo-specific rules for the unattended night agent (harness lives in
`~/Projects/night-shift`). Read `CLAUDE.md` too. This file wins where they
conflict.

## What this product is

A personal workout tracker for one lifter: generates workouts, logs sets,
tracks progression, imports Apple Health data. Mobile-first PWA (430×932).
The domain is strength training: sets, reps, progressive overload, e1RM,
recovery, a lean-out phase. Units are **kg and meters in the DB, lbs and
miles in the UI**. Get that wrong and real numbers are off by 2.2×.

## Check list (all must pass before every commit)

```bash
npm run build -w packages/shared        # after ANY edit in packages/shared/src
npm run build                           # shared → api (tsc) → web (vite)
npm run test:run -w packages/api
npm run test:run -w packages/web
npm run lint
npm run check -w packages/web           # svelte-check; installed, needs no network. Always run it after a .svelte edit
```

Single API test file: `npx vitest run packages/api/src/lib/<file>.test.ts`.

## Rules

- There is **no database** in this clone, and there must not be one. Tests use
  `createTestDb()` from `packages/api/src/lib/test-helpers.ts` (in-memory).
  Never create or open `fitlocal.db`. Don't start the dev server
  (`dev:api:scratch` copies the real DB, which isn't here). Test routes with
  Fastify `app.inject` in Vitest. For new route tests, follow CLAUDE.md:
  point `DATABASE_PATH` at a temp file and run `migrate.ts` first.
- CLAUDE.md's "curl the dev URL" and `/playwright-test` steps are for daytime
  sessions. Skip them tonight; the morning review covers manual checks.
- No network: no production API, no Fly, no GitHub. Everything needed is local.
- Migrations are inline, idempotent `ALTER TABLE` statements in
  `packages/api/src/migrate.ts`. A spec that needs a schema change must say so;
  if it doesn't, don't change the schema.
- New routes get runtime validation schemas (see `routes/sets.ts` for the
  convention) and tests.
- Svelte 5 runes only. UI changes must work at 430×932.
- Don't edit `.github/`, `fly.toml`, `Dockerfile`, `litestream.yml`, or
  `.claude/`.

## Reviewer focus

- **designer**: matches existing pages (`packages/web/src/routes/programs` is
  the closest sibling for import/export UI); thumb-reachable; error states.
- **domain-expert**: units (kg vs lbs), set/rep semantics, that progression
  and exercise matching behave the same for existing data.
- **performance**: the exercise list query runs on every routine/program
  request; don't add per-row queries.
