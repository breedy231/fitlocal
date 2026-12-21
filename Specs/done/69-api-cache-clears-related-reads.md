# 69: A write clears every cached read it makes stale

No dependencies. Web lib only (`packages/web/src/lib/api-cache.svelte.ts`).

## Goal

`relatedPrefixes(path)` (line ~170) decides which cached GETs a write clears.
Several pages read data that a write changes but that is not on the list, so the
old copy stays on screen until its time limit runs out (1 minute by default):
1. A workout or set write (`/workouts`, `/sets`, `/workout-exercises`) clears
   `/workouts`, `/recovery-summary`, `/reports/` and `/leanout-status`, but not
   the home-page reads built from the same sets: `/weekly-goals`,
   `/training-load`, `/deload-check`, `/achievements`, `/challenges/current`,
   `/goals/weekly-progress`, `/reentry`. After you finish a workout and go home,
   the weekly goal rings and the load card can still show the numbers from before it.
2. A health write (`/health...`) clears `/health`, `/reports/`, `/leanout-status`
   but not `/goals/daily-nutrition`, which reads today's `health_snapshots` row.
3. A program write other than `/programs/active...`, for example
   `POST /programs/5/activate`, `DELETE /programs/5`, `POST /programs/import-json`,
   returns no prefixes at all, so `/programs` and `/programs/active` stay stale
   (the programs page works around it by calling `refresh()` itself; the home
   page does not).
4. A routine write (`/routines`, `/routines/5`, `/routines/import-json`) clears
   nothing, so `cachedGet('/routines')` is stale.

## Scope

In, `relatedPrefixes` only (keep the existing prefixes and their order, append):
- workout/set/workout-exercise writes also return `/weekly-goals`,
  `/training-load`, `/deload-check`, `/achievements`, `/challenges/current`,
  `/goals/weekly-progress`, `/reentry`.
- `/health...` writes also return `/goals/daily-nutrition`.
- any path starting `/programs` also returns `/programs` (this covers
  `/programs/active...` too, so replace the existing `/programs/active` rule
  with `path.startsWith('/programs')`; the result for `/programs/active` stays
  `['/programs']`).
- any path starting `/routines` returns `/routines`.
- `invalidateAfterMutation` already de-duplicates prefixes; do not change it.
- Do not add `/goals` as a prefix for workout writes (it would also refetch
  settings goals for nothing).

Tests (`lib/api-cache.test.ts`, extend the `relatedPrefixes` table and the
`invalidateAfterMutation` block):
- `/sets/12` and `/workouts/5` include each of the seven new prefixes, and still
  start with the four old ones in the old order.
- `/health/sync` includes `/goals/daily-nutrition`.
- `/programs/5/activate`, `/programs/import-json`, `/programs/active` all give
  `['/programs']`; `/programs/active` result is unchanged.
- `/routines/3` and `/routines/import-json` give `['/routines']`.
- `/nothing-matches-this` is still `[]`, and `/exercises/3` still `['/exercises']`.
- One behaviour test: with an active `cachedGet('/weekly-goals')` instance,
  `invalidateAfterMutation('/sets/1')` triggers a refetch of it (follow the
  existing test at "a set write refreshes workouts...").

Out: TTLs, eviction, the service-worker message, any `.svelte` file.

## Done when

Web tests, build, lint pass. (No `.svelte` file is touched, so svelte-check is
not needed.)
