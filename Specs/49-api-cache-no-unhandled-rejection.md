# 49: A failed fetch in `cachedGet` leaves no unhandled rejection

## Goal

In `packages/web/src/lib/api-cache.svelte.ts`, `doFetch` does
`promise.finally(() => inflight.delete(path))` and drops the result. When the
request fails, that derived promise rejects with nobody listening. In the
browser this is console noise; in Vitest it fails the run, which is why two
tests in `api-cache.test.ts` ("keeps stale data and clears loading when a
refetch fails", "clears loading, with no data, when the very first fetch
fails") overwrite `failing.finally` as a workaround.

## Scope

In:
- Replace the line with `promise.then(clean, clean)` (where `clean` deletes the
  in-flight entry) or add `.catch(() => {})`. The in-flight entry must still be
  removed on both success and failure. Behaviour for callers does not change:
  the later `.then/.catch/.finally` chain still keeps stale data and clears
  `loading`.
- Remove the `failing.finally = ...` overrides and their comment from those two
  tests so they use a plain `Promise.reject(new Error('offline'))`. They must
  pass with no unhandled-rejection error.
- Add one test: after a failed fetch the in-flight entry is gone, so the next
  `refresh()` calls `api` again.

Out: invalidation while a request is in flight (spec 50), the TTL table, any
other file.

## Done when

Web tests, build, lint pass.
