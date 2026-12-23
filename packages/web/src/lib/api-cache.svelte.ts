import { api } from './api';
import { browser } from '$app/environment';

interface CacheEntry<T = unknown> {
  data: T;
  timestamp: number;
}

const cache = new Map<string, CacheEntry>();
const MAX_ENTRIES = 100;
const inflight = new Map<string, Promise<unknown>>();
// Requests that invalidateCache cancelled while they were in flight. Their
// responses predate the write, so they must not reach the cache or the page.
const superseded = new WeakSet<Promise<unknown>>();
// Active refreshers: path → doFetch callback, so invalidateCache can trigger re-fetches
const refreshers = new Map<string, () => void>();

// Staleness TTLs in milliseconds by path prefix (longest prefix match wins)
const STALE_MS: [string, number][] = [
  ['/exercises', 60 * 60 * 1000],       // 1 hour
  ['/stretches', 60 * 60 * 1000],       // 1 hour
  ['/recovery-summary', 2 * 60 * 1000], // 2 min
  ['/programs/active', 2 * 60 * 1000],  // 2 min
  ['/programs', 5 * 60 * 1000],         // 5 min
  ['/workouts', 60 * 1000],             // 1 min
  ['/reports/', 60 * 1000],             // 1 min
  ['/health-snapshots', 5 * 60 * 1000], // 5 min
];

function getTTL(path: string): number {
  for (const [prefix, ttl] of STALE_MS) {
    if (path.startsWith(prefix)) return ttl;
  }
  return 60 * 1000; // default 1 min
}

function evictOldest() {
  if (cache.size < MAX_ENTRIES) return;
  let oldestKey = '';
  let oldestTime = Infinity;
  for (const [key, entry] of cache) {
    if (entry.timestamp < oldestTime) {
      oldestTime = entry.timestamp;
      oldestKey = key;
    }
  }
  if (oldestKey) cache.delete(oldestKey);
}

/**
 * Stale-while-revalidate API fetch.
 * Returns an object with reactive $state fields:
 *   - data: cached value (or null if no cache)
 *   - loading: true only if no cache exists and fetch is in flight
 *   - refresh(): manually trigger a re-fetch
 */
export function cachedGet<T>(path: string): { data: T | null; loading: boolean; refresh: () => void } {
  // SSR: return inert object — client will hydrate and fetch
  if (!browser) {
    return {
      get data() { return null; },
      get loading() { return true; },
      refresh() {},
    };
  }

  const entry = cache.get(path) as CacheEntry<T> | undefined;
  const now = Date.now();
  const ttl = getTTL(path);
  const isFresh = entry && (now - entry.timestamp < ttl);

  const state = $state<{ data: T | null; loading: boolean }>({
    data: entry?.data ?? null,
    loading: !entry,
  });

  const doFetch = () => {
    // Deduplicate concurrent requests to the same path
    let mine = inflight.get(path) as Promise<T> | undefined;
    if (!mine) {
      const started = api<T>(path);
      mine = started;
      inflight.set(path, started);
      // Both handlers, not .finally: a failed request must still clear the
      // in-flight entry, and .finally's derived promise would reject unhandled.
      // Only clear our own entry: invalidateCache may have replaced it.
      const clean = () => { if (inflight.get(path) === started) inflight.delete(path); };
      started.then(clean, clean);
    }
    mine
      .then((result) => {
        if (superseded.has(mine)) return; // predates a write; the newer request wins
        evictOldest();
        cache.set(path, { data: result, timestamp: Date.now() });
        state.data = result;
      })
      .catch(() => {
        // Network error — keep stale data if we have it
      })
      .finally(() => {
        if (!superseded.has(mine)) {
          state.loading = false;
          return;
        }
        // Superseded: wait for the replacement (and any replacement of that),
        // then take whatever was cached. This instance may not be the one
        // invalidateCache refreshes, so nothing else would update it.
        const settle = () => {
          const next = inflight.get(path);
          if (next) {
            next.then(settle, settle);
            return;
          }
          const entry = cache.get(path) as CacheEntry<T> | undefined;
          if (entry) state.data = entry.data;
          state.loading = false;
        };
        settle();
      });
  };

  if (!isFresh) {
    doFetch();
  } else {
    state.loading = false;
  }

  // Register so invalidateCache can trigger a re-fetch
  refreshers.set(path, doFetch);

  return {
    get data() { return state.data; },
    get loading() { return state.loading; },
    refresh: doFetch,
  };
}

/**
 * Invalidate cache entries matching a path prefix.
 */
export function invalidateCache(pathPrefix: string) {
  // A GET still in flight started before this write. Mark it superseded and
  // forget it, so the refreshes below start a new request instead of joining it.
  for (const [key, promise] of inflight) {
    if (key.startsWith(pathPrefix)) {
      superseded.add(promise);
      inflight.delete(key);
    }
  }
  for (const key of cache.keys()) {
    if (key.startsWith(pathPrefix)) {
      cache.delete(key);
    }
  }
  // Trigger re-fetch on any active cachedGet instances matching this prefix
  for (const [key, refresh] of refreshers) {
    if (key.startsWith(pathPrefix)) {
      refresh();
    }
  }
}

function unique(values: string[]): string[] {
  return values.filter((v, i) => values.indexOf(v) === i);
}

/**
 * GET-cache prefixes a write to `path` makes stale.
 */
export function relatedPrefixes(path: string): string[] {
  const prefixes: string[] = [];

  // Workout-related mutations bust workout, recovery, report and home-page caches
  if (path.startsWith('/workouts') || path.startsWith('/sets') || path.startsWith('/workout-exercises')) {
    // /leanout-status: runs this week and lift retention come from logged sets.
    prefixes.push('/workouts', '/recovery-summary', '/reports/', '/leanout-status');
    // Home-page reads built from the same sets: goal rings, load card, deload
    // check, achievements, challenge, re-entry card.
    prefixes.push(
      '/weekly-goals',
      '/training-load',
      '/deload-check',
      '/achievements',
      '/challenges/current',
      '/reentry',
    );
  }

  // Any program write (activate, delete, import, advance) makes the list and
  // the active program stale
  if (path.startsWith('/programs')) {
    prefixes.push('/programs');
  }

  // Exercise changes
  if (path.startsWith('/exercises')) {
    prefixes.push('/exercises');
  }

  // Health data changes
  if (path.startsWith('/health')) {
    // /goals/daily-nutrition reads today's health_snapshots row;
    // /goals/weekly-progress reads goals plus health_snapshots (calories, weight).
    prefixes.push(
      '/health',
      '/reports/',
      '/leanout-status',
      '/goals/daily-nutrition',
      '/goals/weekly-progress',
    );
  }

  // Goals changes
  if (path.startsWith('/goals')) {
    prefixes.push('/goals', '/reports/', '/leanout-status');
  }

  // Routine changes (create, edit, delete, import)
  if (path.startsWith('/routines')) {
    prefixes.push('/routines');
  }

  return prefixes;
}

/**
 * Invalidation rules triggered by mutations.
 * Call this after a successful POST/PUT/PATCH/DELETE (or a batch of replayed ones).
 */
export function invalidateAfterMutation(paths: string | string[]) {
  const mutated = typeof paths === 'string' ? [paths] : paths;
  const prefixes = unique(mutated.flatMap(relatedPrefixes));
  for (const prefix of prefixes) invalidateCache(prefix);

  // Bust the service worker's offline copies too. Send the related prefixes,
  // not just the mutated path: a PATCH /sets/12 has to clear the SW's cached
  // /api/workouts/* or offline reads keep serving the pre-change workout.
  const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker?.controller : null;
  if (sw) {
    for (const pathPrefix of unique([...mutated, ...prefixes])) {
      sw.postMessage({ type: 'INVALIDATE_API_CACHE', pathPrefix });
    }
  }
}
