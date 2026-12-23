# 93: One function writes a day of health data

Step 1 of 5 of the health data project (see `Specs/README.md`). No
dependencies. A refactor: no route changes behaviour. Adds
`packages/api/src/lib/health-store.ts` and tests; edits `routes/health.ts` and
`lib/assistant/tools.ts`.

## Goal

Seven places have their own "find the row for this date, then update or insert"
code for `health_snapshots`: `/health-snapshots`, `/health/sync`,
`/health/sync-batch`, `/health/auto-export`, `/health/import-samples` and
`/health/import-apple` in `routes/health.ts`, and `logBodyWeight` in
`lib/assistant/tools.ts`. They have drifted (spec 94 fixes that). A new metric
means editing all of them.

This step moves the four that already follow the rule "null, missing or zero
means not sent": `/health-snapshots`, `/health/sync`, `/health/auto-export`
and `logBodyWeight`.

## Existing tests that pin this

`health.ingest.test.ts`, `health.sync.test.ts`, `health.auto-export.test.ts`,
`health.sync-logging.test.ts`. Nothing pins what `logBodyWeight` stores next to
other columns, so **first** add that test (below) and see it pass on the old code.

## Scope

1. `lib/health-store.ts`:
   - `type HealthDay`: the ten optional numbers under their camelCase names
     (`restingHr`, `hrv`, `sleepHours`, `steps`, `bodyWeightKg`, `calories`,
     `proteinG`, `bodyFatPct`, `leanMassKg`, `waistCm`), each
     `number | null | undefined`.
   - `saveHealthDay(tx, date, values): 'inserted' | 'updated'`. Drops null,
     missing and zero values, writes the rest, and leaves every other column
     alone. A new date with nothing left still gets a row (both single-day
     routes do that today). An existing date with nothing left is not written
     and answers `'updated'`. `tx` may be the db or a transaction.
   - It does no unit conversion, no body-fat clean-up and no date check; callers
     keep those. It logs nothing.
2. Use it in the four callers. Status codes, response bodies and log lines stay
   the same. `/health/auto-export` keeps its own rule (a part-day total only
   raises the stored value): it reads the stored steps, decides, then calls the
   function, and still skips a day with 0 steps without making a row.
3. Leave `sync-batch`, `import-samples` and `import-apple` for spec 94.

## Tests

`lib/health-store.test.ts` (temp DB, `migrate.js`): insert; update keeps the
other nine columns; zero and null do not overwrite; an empty day inserts a bare
row, and leaves an existing one alone; works inside `db.transaction` and rolls
back with it. `lib/assistant/tools.test.ts`
has a hand-written `health_snapshots` table without several columns: first switch
it to `migrate.js` (or add the missing columns), with its assertions unchanged.
In that file: logging a weight on a day with steps and calories
keeps both, and a second weight replaces the first with one row.

Out of scope: the three batch imports, new metrics, the schema.

## Done when

The existing health route tests pass with no edits; new tests pass; build, API and web tests and
lint pass.
