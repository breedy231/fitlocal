# 50: Invalidating a path during an in-flight GET fetches fresh data

Do spec 49 first (same lines).

## Goal

In `packages/web/src/lib/api-cache.svelte.ts`, `doFetch` joins an existing
in-flight request for the path. If a write calls `invalidateCache(path)` while
an older GET is still in flight, the refresh re-uses that older request. Its
response was produced before the write, and it is then cached for the full TTL,
so the page shows stale data after a save. `api-cache.test.ts` has this pinned
as `it.fails('starts a new request when invalidated while a fetch is in flight')`.

## Scope

In:
- `invalidateCache(prefix)` also deletes every `inflight` entry whose key starts
  with the prefix, before it calls the refreshers. The refresh then starts a new
  request.
- The older request must not overwrite newer data when it finishes late. In
  `doFetch`, only write `cache.set(...)` and `state.data` if
  `inflight.get(path)` is still this request's promise, or (simpler) a per-path
  request counter still matches. A superseded response is dropped. It must
  still not leave `state.loading` true forever: the newer request clears it.
- Tests in `api-cache.test.ts`: change the `it.fails` to `it`; add a case where
  the old request resolves AFTER the new one and the cache and `data` keep the
  new value; add a case where the old one resolves first and the cache ends with
  the new one's value.
- A fetch started with no invalidation still dedupes (two `cachedGet` calls for
  the same path make one `api` call): keep that existing test green.

Out: TTLs, eviction, `relatedPrefixes`.

## Done when

Web tests, build, lint pass.
