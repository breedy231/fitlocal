import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { relatedPrefixes } from './api-cache.svelte';

// api-cache.svelte.ts keeps module-level state (cache, in-flight map,
// refreshers), so every test gets a fresh copy of the module via
// vi.resetModules() and a dynamic import. `./api` is mocked so no test touches
// the network, and `$app/environment` says we are in the browser.
vi.mock('./api', () => ({ api: vi.fn() }));
vi.mock('$app/environment', () => ({ browser: true }));

type CacheMod = typeof import('./api-cache.svelte');

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Let the .then/.catch/.finally chains inside cachedGet run.
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

let mod: CacheMod;
let apiMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
  vi.resetModules();
  mod = await import('./api-cache.svelte');
  apiMock = (await import('./api')).api as unknown as ReturnType<typeof vi.fn>;
  apiMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Fetch `path` once and let it settle, so the cache holds `data` for it. */
async function prime(path: string, data: unknown = { path }) {
  apiMock.mockResolvedValueOnce(data);
  const r = mod.cachedGet(path);
  await flush();
  return r;
}

const callsFor = (path: string) => apiMock.mock.calls.filter((c) => c[0] === path).length;

describe('cachedGet', () => {
  it('fetches on a cold cache: loading is true, then false with the data', async () => {
    const d = deferred<{ a: number }>();
    apiMock.mockReturnValueOnce(d.promise);

    const r = mod.cachedGet<{ a: number }>('/things');
    expect(r.loading).toBe(true);
    expect(r.data).toBeNull();
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(apiMock).toHaveBeenCalledWith('/things');

    d.resolve({ a: 1 });
    await flush();
    expect(r.loading).toBe(false);
    expect(r.data).toEqual({ a: 1 });
  });

  it('does not fetch again inside the TTL, and is not loading', async () => {
    await prime('/things', { a: 1 });
    vi.advanceTimersByTime(30_000); // default TTL is 1 min

    const r = mod.cachedGet<{ a: number }>('/things');
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(r.data).toEqual({ a: 1 });
    expect(r.loading).toBe(false);
  });

  it('after the TTL returns the old data first, then swaps in the new data', async () => {
    await prime('/things', { v: 'old' });
    vi.advanceTimersByTime(61_000);

    const d = deferred<{ v: string }>();
    apiMock.mockReturnValueOnce(d.promise);
    const r = mod.cachedGet<{ v: string }>('/things');
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(r.data).toEqual({ v: 'old' }); // stale-while-revalidate
    expect(r.loading).toBe(false);

    d.resolve({ v: 'new' });
    await flush();
    expect(r.data).toEqual({ v: 'new' });
  });

  it('makes one api call for concurrent callers of the same path', async () => {
    const d = deferred<{ a: number }>();
    apiMock.mockReturnValueOnce(d.promise);

    const r1 = mod.cachedGet<{ a: number }>('/things');
    const r2 = mod.cachedGet<{ a: number }>('/things');
    expect(apiMock).toHaveBeenCalledTimes(1);

    d.resolve({ a: 1 });
    await flush();
    expect(r1.data).toEqual({ a: 1 });
    expect(r2.data).toEqual({ a: 1 });
  });

  it('keeps stale data and clears loading when a refetch fails', async () => {
    await prime('/things', { v: 'old' });
    vi.advanceTimersByTime(61_000);

    apiMock.mockReturnValueOnce(Promise.reject(new Error('offline')));
    const r = mod.cachedGet<{ v: string }>('/things');
    await flush();

    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(r.data).toEqual({ v: 'old' });
    expect(r.loading).toBe(false);
  });

  it('clears loading, with no data, when the very first fetch fails', async () => {
    apiMock.mockReturnValueOnce(Promise.reject(new Error('offline')));
    const r = mod.cachedGet('/things');
    await flush();
    expect(r.data).toBeNull();
    expect(r.loading).toBe(false);
  });

  it('drops the in-flight entry after a failed fetch, so refresh() calls api again', async () => {
    apiMock.mockReturnValueOnce(Promise.reject(new Error('offline')));
    const r = mod.cachedGet<{ v: number }>('/things');
    await flush();
    expect(callsFor('/things')).toBe(1);

    apiMock.mockResolvedValueOnce({ v: 2 });
    r.refresh();
    await flush();
    expect(callsFor('/things')).toBe(2);
    expect(r.data).toEqual({ v: 2 });
    expect(r.loading).toBe(false);
  });

  it('refresh() fetches again even inside the TTL', async () => {
    const r = await prime('/things', { v: 1 });
    apiMock.mockResolvedValueOnce({ v: 2 });
    r.refresh();
    await flush();
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(r.data).toEqual({ v: 2 });
  });
});

describe('TTL by path prefix', () => {
  // Fetch `path`, move the clock by `ms`, ask again, and say whether it refetched.
  async function refetchedAfter(path: string, ms: number): Promise<boolean> {
    await prime(path);
    const before = apiMock.mock.calls.length;
    vi.advanceTimersByTime(ms);
    apiMock.mockReturnValueOnce(new Promise(() => {})); // never settles
    mod.cachedGet(path);
    return apiMock.mock.calls.length > before;
  }
  const MIN = 60_000;

  it('/programs/active is 2 min (its rule is listed before /programs, which is 5 min)', async () => {
    expect(await refetchedAfter('/programs/active', 2 * MIN - 1)).toBe(false);
  });
  it('/programs/active is stale at 2 min', async () => {
    expect(await refetchedAfter('/programs/active', 2 * MIN)).toBe(true);
  });
  it('/programs is fresh at 4 min 59 s and stale at 5 min', async () => {
    expect(await refetchedAfter('/programs', 5 * MIN - 1000)).toBe(false);
  });
  it('/programs is stale at 5 min', async () => {
    expect(await refetchedAfter('/programs', 5 * MIN)).toBe(true);
  });
  it('/exercises is fresh for 59 min', async () => {
    expect(await refetchedAfter('/exercises', 59 * MIN)).toBe(false);
  });
  it('/exercises is stale after 1 h', async () => {
    expect(await refetchedAfter('/exercises', 60 * MIN)).toBe(true);
  });
  it('an unknown path is 1 min', async () => {
    expect(await refetchedAfter('/nope', 59_000)).toBe(false);
  });
  it('an unknown path is stale at 1 min', async () => {
    expect(await refetchedAfter('/nope', MIN)).toBe(true);
  });
});

describe('invalidateCache', () => {
  it('drops matching entries, keeps the rest, and refetches active matching paths', async () => {
    const w5 = await prime('/workouts/5', { id: 5, v: 'old' });
    await prime('/workouts', [{ id: 5 }]);
    await prime('/exercises', [{ id: 1 }]);
    expect(apiMock).toHaveBeenCalledTimes(3);

    // The refetches never settle, so any data we still see came from the cache.
    apiMock.mockReturnValue(new Promise(() => {}));
    mod.invalidateCache('/workouts');

    // Active cachedGet instances on matching paths were re-run...
    expect(callsFor('/workouts/5')).toBe(2);
    expect(callsFor('/workouts')).toBe(2);
    expect(callsFor('/exercises')).toBe(1);
    // ...the entries are gone (a new reader sees a cold cache)...
    const again = mod.cachedGet('/workouts/5');
    expect(again.data).toBeNull();
    expect(again.loading).toBe(true);
    // ...and /exercises is untouched.
    const ex = mod.cachedGet('/exercises');
    expect(ex.data).toEqual([{ id: 1 }]);
    expect(ex.loading).toBe(false);
    // The instance that was already on screen keeps showing what it had.
    expect(w5.data).toEqual({ id: 5, v: 'old' });
  });

  it('pushes the refetched data to an active instance', async () => {
    const r = await prime('/workouts', { v: 1 });
    apiMock.mockResolvedValueOnce({ v: 2 });
    mod.invalidateCache('/workouts');
    await flush();
    expect(r.data).toEqual({ v: 2 });
  });

  // A write that lands while an older GET is in flight must not be answered by
  // that older GET: its body predates the write.
  it('starts a new request when invalidated while a fetch is in flight', async () => {
    const first = deferred<{ v: string }>();
    apiMock.mockReturnValueOnce(first.promise);
    mod.cachedGet('/workouts');

    apiMock.mockReturnValueOnce(new Promise(() => {}));
    mod.invalidateCache('/workouts');
    expect(callsFor('/workouts')).toBe(2);
  });

  it('keeps the new data when the superseded request resolves after it', async () => {
    const oldReq = deferred<{ v: string }>();
    const newReq = deferred<{ v: string }>();
    apiMock.mockReturnValueOnce(oldReq.promise).mockReturnValueOnce(newReq.promise);
    const r = mod.cachedGet<{ v: string }>('/workouts');

    mod.invalidateCache('/workouts');
    newReq.resolve({ v: 'new' });
    await flush();
    expect(r.data).toEqual({ v: 'new' });
    expect(r.loading).toBe(false);

    oldReq.resolve({ v: 'old' });
    await flush();
    expect(r.data).toEqual({ v: 'new' });
    expect(r.loading).toBe(false);
    // A fresh reader gets the new value from the cache, with no extra fetch.
    expect(mod.cachedGet<{ v: string }>('/workouts').data).toEqual({ v: 'new' });
    expect(callsFor('/workouts')).toBe(2);
  });

  it('drops the superseded response when it resolves first; the cache ends with the new one', async () => {
    const oldReq = deferred<{ v: string }>();
    const newReq = deferred<{ v: string }>();
    apiMock.mockReturnValueOnce(oldReq.promise).mockReturnValueOnce(newReq.promise);
    const r = mod.cachedGet<{ v: string }>('/workouts');

    mod.invalidateCache('/workouts');
    oldReq.resolve({ v: 'old' });
    await flush();
    // Dropped: nothing cached, nothing shown, and still loading (the new request is pending).
    expect(r.data).toBeNull();
    expect(r.loading).toBe(true);

    newReq.resolve({ v: 'new' });
    await flush();
    expect(r.data).toEqual({ v: 'new' });
    expect(r.loading).toBe(false);
    expect(mod.cachedGet<{ v: string }>('/workouts').data).toEqual({ v: 'new' });
    expect(callsFor('/workouts')).toBe(2);
  });

  it('a superseded request that fails does not clear the newer request from the in-flight map', async () => {
    const oldReq = deferred<{ v: string }>();
    const newReq = deferred<{ v: string }>();
    apiMock.mockReturnValueOnce(oldReq.promise).mockReturnValueOnce(newReq.promise);
    mod.cachedGet('/workouts');
    mod.invalidateCache('/workouts');

    oldReq.reject(new Error('offline'));
    await flush();
    // The new request is still in flight, so a refresh joins it instead of calling api again.
    const r2 = mod.cachedGet<{ v: string }>('/workouts');
    expect(callsFor('/workouts')).toBe(2);

    newReq.resolve({ v: 'new' });
    await flush();
    expect(r2.data).toEqual({ v: 'new' });
  });

  it('an earlier instance whose request was superseded ends up with the new data', async () => {
    const oldReq = deferred<{ v: string }>();
    const newReq = deferred<{ v: string }>();
    apiMock.mockReturnValueOnce(oldReq.promise).mockReturnValueOnce(newReq.promise);
    const a = mod.cachedGet<{ v: string }>('/workouts');
    const b = mod.cachedGet<{ v: string }>('/workouts'); // joins the first request
    mod.invalidateCache('/workouts'); // refreshes b only (last registered)

    oldReq.resolve({ v: 'old' });
    newReq.resolve({ v: 'new' });
    await flush();
    expect(b.data).toEqual({ v: 'new' });
    expect(a.data).toEqual({ v: 'new' });
    expect(a.loading).toBe(false);
  });

  it('two invalidations in a row: every instance ends with the newest data and is not loading', async () => {
    const r1 = deferred<{ v: string }>();
    const r2 = deferred<{ v: string }>();
    const r3 = deferred<{ v: string }>();
    apiMock.mockReturnValueOnce(r1.promise).mockReturnValueOnce(r2.promise).mockReturnValueOnce(r3.promise);
    const a = mod.cachedGet<{ v: string }>('/workouts');
    const b = mod.cachedGet<{ v: string }>('/workouts');
    mod.invalidateCache('/workouts'); // r1 superseded, r2 starts
    r1.resolve({ v: 'one' });
    await flush();
    mod.invalidateCache('/workouts'); // r2 superseded, r3 starts
    r2.resolve({ v: 'two' });
    await flush();
    expect(a.data).toBeNull();
    expect(a.loading).toBe(true);

    r3.resolve({ v: 'three' });
    await flush();
    expect(a.data).toEqual({ v: 'three' });
    expect(a.loading).toBe(false);
    expect(b.data).toEqual({ v: 'three' });
    expect(b.loading).toBe(false);
    expect(callsFor('/workouts')).toBe(3);
  });

  it('if the replacement request fails, the on-screen instance keeps its pre-write data and stops loading', async () => {
    const r = await prime('/workouts', { v: 'old' });
    const older = deferred<{ v: string }>();
    const replacement = deferred<{ v: string }>();
    apiMock.mockReturnValueOnce(older.promise).mockReturnValueOnce(replacement.promise);
    r.refresh(); // an older request is in flight
    mod.invalidateCache('/workouts'); // supersedes it and starts the replacement
    replacement.reject(new Error('offline'));
    await flush();
    expect(r.data).toEqual({ v: 'old' });
    expect(r.loading).toBe(false);
  });

  it('does not touch in-flight requests for paths outside the prefix', async () => {
    const other = deferred<{ v: string }>();
    apiMock.mockReturnValueOnce(other.promise);
    const r = mod.cachedGet<{ v: string }>('/exercises');
    mod.invalidateCache('/workouts');
    expect(callsFor('/exercises')).toBe(1);
    other.resolve({ v: 'x' });
    await flush();
    expect(r.data).toEqual({ v: 'x' });
  });
});

describe('invalidateAfterMutation', () => {
  it('a set write refreshes workouts, recovery-summary, reports and leanout-status, not exercises', async () => {
    await prime('/workouts');
    await prime('/recovery-summary');
    await prime('/reports/volume');
    await prime('/leanout-status');
    await prime('/exercises');

    apiMock.mockReturnValue(new Promise(() => {}));
    mod.invalidateAfterMutation('/sets/12');

    expect(callsFor('/workouts')).toBe(2);
    expect(callsFor('/recovery-summary')).toBe(2);
    expect(callsFor('/reports/volume')).toBe(2);
    expect(callsFor('/leanout-status')).toBe(2);
    expect(callsFor('/exercises')).toBe(1);
  });

  it('a set write also refetches an active /weekly-goals read (home-page goal rings)', async () => {
    await prime('/weekly-goals');
    await prime('/exercises');

    apiMock.mockReturnValue(new Promise(() => {}));
    mod.invalidateAfterMutation('/sets/1');

    expect(callsFor('/weekly-goals')).toBe(2);
    expect(callsFor('/exercises')).toBe(1);
  });

  describe('service worker', () => {
    it('posts INVALIDATE_API_CACHE for the mutated path and each prefix, once each', () => {
      const postMessage = vi.fn();
      vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } });

      mod.invalidateAfterMutation('/sets/12');

      const sent = postMessage.mock.calls.map((c) => c[0]);
      expect(sent.every((m) => m.type === 'INVALIDATE_API_CACHE')).toBe(true);
      expect(sent.map((m) => m.pathPrefix)).toEqual([
        '/sets/12',
        '/workouts',
        '/recovery-summary',
        '/reports/',
        '/leanout-status',
        '/weekly-goals',
        '/training-load',
        '/deload-check',
        '/achievements',
        '/challenges/current',
        '/reentry',
      ]);
    });

    it('de-duplicates prefixes across an array of paths', () => {
      const postMessage = vi.fn();
      vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } });

      mod.invalidateAfterMutation(['/sets/12', '/workouts/3', '/sets/12']);

      const prefixes = postMessage.mock.calls.map((c) => c[0].pathPrefix);
      expect(new Set(prefixes).size).toBe(prefixes.length);
      expect(prefixes).toEqual([
        '/sets/12',
        '/workouts/3',
        '/workouts',
        '/recovery-summary',
        '/reports/',
        '/leanout-status',
        '/weekly-goals',
        '/training-load',
        '/deload-check',
        '/achievements',
        '/challenges/current',
        '/reentry',
      ]);
    });

    it('does not throw with no controller', () => {
      vi.stubGlobal('navigator', { serviceWorker: { controller: null } });
      expect(() => mod.invalidateAfterMutation('/sets/12')).not.toThrow();
    });

    it('does not throw when there is no serviceWorker at all', () => {
      vi.stubGlobal('navigator', {});
      expect(() => mod.invalidateAfterMutation('/sets/12')).not.toThrow();
    });
  });
});

describe('eviction', () => {
  it('after 101 distinct paths the oldest is gone and the other 100 stay', async () => {
    for (let i = 0; i < 101; i++) {
      await prime(`/p/${i}`);
      vi.advanceTimersByTime(1); // distinct timestamps, far inside the 1 min TTL
    }
    expect(apiMock).toHaveBeenCalledTimes(101);

    apiMock.mockReturnValue(new Promise(() => {}));
    for (let i = 1; i <= 100; i++) mod.cachedGet(`/p/${i}`);
    expect(apiMock).toHaveBeenCalledTimes(101); // all 100 still cached

    mod.cachedGet('/p/0');
    expect(apiMock).toHaveBeenCalledTimes(102); // the oldest was evicted
  });
});

const OLD_WORKOUT_PREFIXES = ['/workouts', '/recovery-summary', '/reports/', '/leanout-status'];
const NEW_WORKOUT_PREFIXES = [
  '/weekly-goals',
  '/training-load',
  '/deload-check',
  '/achievements',
  '/challenges/current',
  '/reentry',
];

const HEALTH_PREFIXES = [
  '/health',
  '/reports/',
  '/leanout-status',
  '/goals/daily-nutrition',
  '/goals/weekly-progress',
];

describe('relatedPrefixes', () => {
  it.each([
    ['/programs/active', ['/programs']],
    ['/programs/5/activate', ['/programs']],
    ['/programs/import-json', ['/programs']],
    ['/routines', ['/routines']],
    ['/routines/3', ['/routines']],
    ['/routines/import-json', ['/routines']],
    ['/exercises/3', ['/exercises']],
    ['/health-snapshots', HEALTH_PREFIXES],
    ['/health/sync', HEALTH_PREFIXES],
    ['/goals', ['/goals', '/reports/', '/leanout-status']],
    ['/workouts/5', [...OLD_WORKOUT_PREFIXES, ...NEW_WORKOUT_PREFIXES]],
    ['/sets/12', [...OLD_WORKOUT_PREFIXES, ...NEW_WORKOUT_PREFIXES]],
    ['/workout-exercises/3', [...OLD_WORKOUT_PREFIXES, ...NEW_WORKOUT_PREFIXES]],
    ['/nothing-matches-this', []],
  ])('%s -> %j', (path, expected) => {
    expect(relatedPrefixes(path)).toEqual(expected);
  });

  it('a workout write does not clear /goals (settings goals are unaffected)', () => {
    expect(relatedPrefixes('/sets/12')).not.toContain('/goals');
  });

  // /goals/weekly-progress reads only user_goals and health_snapshots (spec 83).
  it.each(['/sets/12', '/workouts/5', '/workout-exercises/3'])(
    'a write to %s does not clear /goals/weekly-progress',
    (path) => {
      expect(relatedPrefixes(path)).not.toContain('/goals/weekly-progress');
    },
  );

  it.each(['/health/sync', '/health-snapshots'])(
    'a write to %s clears both goals reads, daily-nutrition first',
    (path) => {
      const prefixes = relatedPrefixes(path);
      expect(prefixes).toContain('/goals/daily-nutrition');
      const nutrition = prefixes.indexOf('/goals/daily-nutrition');
      expect(prefixes.indexOf('/goals/weekly-progress')).toBe(nutrition + 1);
    },
  );

  // '/goals' is a prefix of '/goals/weekly-progress', so this one entry covers it.
  it('a /goals write still clears /goals', () => {
    expect(relatedPrefixes('/goals')).toContain('/goals');
  });
});

// The home card's /leanout-status reads sets, health rows and goals, so a write
// to any of them must clear it (spec 29).
describe('relatedPrefixes and /leanout-status', () => {
  it.each(['/sets', '/sets/12', '/workouts', '/workout-exercises/3', '/health/sync', '/goals'])(
    'a write to %s clears /leanout-status',
    (path) => {
      expect(relatedPrefixes(path)).toContain('/leanout-status');
    },
  );

  it('unrelated writes leave it alone', () => {
    expect(relatedPrefixes('/exercises')).not.toContain('/leanout-status');
    expect(relatedPrefixes('/programs/active')).not.toContain('/leanout-status');
  });
});
