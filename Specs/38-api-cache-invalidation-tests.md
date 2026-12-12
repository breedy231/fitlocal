# 38: Tests for api-cache invalidation

## Goal

`packages/web/src/lib/api-cache.svelte.ts` is the in-memory stale-while-
revalidate layer (one of the four cache layers in CLAUDE.md). Only
`relatedPrefixes` and `/leanout-status` are tested (`api-cache.test.ts`, 2
tests). `cachedGet`, `invalidateCache`, `invalidateAfterMutation`, TTLs and
eviction have none. Tests only.

## Scope

In: extend `packages/web/src/lib/api-cache.test.ts` (unit project, node env).
- Mock `./api` (`vi.mock('./api', ...)` so `api` is a `vi.fn`) and
  `$app/environment` with `browser: true`. If mocking `$app/environment` does
  not work under the sveltekit plugin, stop and report under NEEDS INPUT.
  The module keeps global state, so use `vi.resetModules()` and a fresh dynamic
  import in `beforeEach`. Use fake timers for TTL checks.
- `cachedGet`: first call fetches and sets `loading` true then false with the
  data; a second call inside the TTL does not fetch; after the TTL it fetches
  again but still returns the old data first (stale-while-revalidate); two
  concurrent calls to one path make one `api` call; a rejected fetch keeps the
  stale data and clears `loading`.
- TTL by prefix: `/programs/active` 2 min beats `/programs` 5 min (longest
  match); `/exercises` 1 h; unknown path 1 min.
- `invalidateCache('/workouts')` drops `/workouts/5` and `/workouts` entries,
  leaves `/exercises`, and re-runs the fetch for an active `cachedGet` on a
  matching path.
- `invalidateAfterMutation('/sets/12')` invalidates `/workouts`,
  `/recovery-summary`, `/reports/`, `/leanout-status`; an array of paths
  de-duplicates prefixes. With a stubbed `navigator.serviceWorker.controller`
  it posts `INVALIDATE_API_CACHE` for the mutated path and each prefix, once
  each; with no controller it does not throw.
- Eviction: after 101 distinct paths the oldest entry is gone and the rest stay.
- `relatedPrefixes`: add rows for `/programs/active`, `/exercises/3`,
  `/health-snapshots`, `/goals`, and a path with no rule gives `[]`.

Out: any change to `api-cache.svelte.ts`.

## Rule if a test finds a bug

Do not fix it here. Pin with `it.fails(...)` and log one line in
`NIGHT_TODOS.md`. Suspect to check: `doFetch` can write to the cache after
`invalidateCache` ran for the same path (an in-flight fetch finishing after a
write). Pin only if you can show it.

## Done when

`npm run test:run -w packages/web` passes, then build and lint.
