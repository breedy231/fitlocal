import { describe, expect, it, vi } from 'vitest';
import type { GeneratedAlternative } from 'fitlocal-shared';

// The real client pulls in IndexedDB and the service-worker cache; every call
// here goes through an injected fetch instead.
vi.mock('$lib/api', () => ({ api: vi.fn() }));

const { createSwapCandidates, createExerciseHistory, loadAllLastPerformance, fetchLastSets } = await import('./exercise-lookups.svelte');

const alt = (id: number) => ({ id, name: `Alt ${id}` }) as GeneratedAlternative;
const fail = async () => { throw new TypeError('Load failed'); };
type Get = <T>(path: string) => Promise<T>;
const getter = (fn: (path: string) => Promise<unknown>) => vi.fn(fn) as unknown as Get & ReturnType<typeof vi.fn>;

describe('createSwapCandidates', () => {
  const exercises = [{ exerciseId: 1 }, { exerciseId: 2 }];

  it('loads the first three alternatives, excluding the other exercises', async () => {
    const get = getter(async () => ({ alternatives: [alt(5), alt(6), alt(7), alt(8)] }));
    const c = createSwapCandidates(get);
    expect(c.of(1)).toBeUndefined();
    const loading = c.load(exercises, 1);
    expect(c.of(1)).toBe('loading');
    await loading;
    expect(get).toHaveBeenCalledWith('/generate-workout/replace?exerciseId=1&excludeIds=2');
    expect((c.of(1) as GeneratedAlternative[]).map((a) => a.id)).toEqual([5, 6, 7]);
  });

  it('a failed fetch (e.g. the 404 "no alternatives") reads as none found', async () => {
    const c = createSwapCandidates(getter(fail));
    await c.load(exercises, 1);
    expect(c.of(1)).toEqual([]);
  });

  it('prefetch loads every exercise in the workout', async () => {
    const get = getter(async () => ({ alternatives: [alt(5)] }));
    const c = createSwapCandidates(get);
    await c.prefetch(exercises);
    expect(get).toHaveBeenCalledTimes(2);
    expect(c.of(1)).toHaveLength(1);
    expect(c.of(2)).toHaveLength(1);
  });

  it('ensure loads an exercise swapped or added after the prefetch (#137), once', async () => {
    const get = getter(async () => ({ alternatives: [alt(5)] }));
    const c = createSwapCandidates(get);
    await c.prefetch(exercises);
    get.mockClear();

    const afterSwap = [{ exerciseId: 9 }, { exerciseId: 2 }];
    c.ensure(afterSwap, 9);
    expect(c.of(9)).toBe('loading');
    c.ensure(afterSwap, 9); // second tap while loading: no second request
    await vi.waitFor(() => expect(c.of(9)).toHaveLength(1));
    c.ensure(afterSwap, 9); // cached: no request
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/generate-workout/replace?exerciseId=9&excludeIds=2');
  });

  it('ensure retries after an empty or failed result', async () => {
    let calls = 0;
    const get = getter(async () => { if (++calls === 1) throw new Error('offline'); return { alternatives: [alt(5)] }; });
    const c = createSwapCandidates(get);
    await c.load(exercises, 1);
    expect(c.of(1)).toEqual([]);
    c.ensure(exercises, 1);
    await vi.waitFor(() => expect(c.of(1)).toHaveLength(1));
  });

  it('swapping the same slot twice: each new exercise gets its own candidates', async () => {
    const get = getter(async (path) => ({ alternatives: [alt(Number(/exerciseId=(\d+)/.exec(path)![1]) + 100)] }));
    const c = createSwapCandidates(get);
    c.ensure([{ exerciseId: 9 }, { exerciseId: 2 }], 9);
    c.ensure([{ exerciseId: 12 }, { exerciseId: 2 }], 12);
    await vi.waitFor(() => {
      expect((c.of(9) as GeneratedAlternative[])[0].id).toBe(109);
      expect((c.of(12) as GeneratedAlternative[])[0].id).toBe(112);
    });
  });
});

describe('createExerciseHistory', () => {
  const points = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ date: `2026-01-0${n}` }));

  it('toggle shows the last five sessions, toggle again hides them', async () => {
    const get = getter(async () => ({ dataPoints: points }));
    const h = createExerciseHistory(get);
    await h.toggle(3);
    expect(get).toHaveBeenCalledWith('/reports/exercise-progression?exerciseId=3');
    expect(h.of(3)).toEqual(points.slice(-5));
    await h.toggle(3);
    expect(h.of(3)).toBeUndefined();
  });

  it('a failed fetch leaves the panel closed', async () => {
    const h = createExerciseHistory(getter(fail));
    await h.toggle(3);
    expect(h.of(3)).toBeUndefined();
  });
});

describe('loadAllLastPerformance', () => {
  it('attaches history where there is some and leaves the rest alone', async () => {
    const exercises: { exerciseId: number; lastPerformance?: { date: string; sets: { reps: number; weightKg: number }[] } | null }[] =
      [{ exerciseId: 1 }, { exerciseId: 2 }, { exerciseId: 3 }];
    const get = getter(async (path) => {
      if (path.startsWith('/exercises/1/')) return { date: '2026-01-01', sets: [{ reps: 8, weightKg: 40 }] };
      if (path.startsWith('/exercises/2/')) return { sets: [] };
      throw new Error('offline');
    });
    await loadAllLastPerformance(exercises, 7, get);
    expect(get).toHaveBeenCalledWith('/exercises/1/last-performance?excludeWorkoutId=7');
    expect(exercises[0].lastPerformance?.sets).toHaveLength(1);
    expect(exercises[1].lastPerformance).toBeUndefined();
    expect(exercises[2].lastPerformance).toBeUndefined();
  });
});

describe('fetchLastSets', () => {
  it('returns the last sets, excluding the current workout', async () => {
    const get = getter(async () => ({ sets: [{ reps: 8, weightKg: 40 }] }));
    expect(await fetchLastSets(5, 7, get)).toEqual([{ reps: 8, weightKg: 40 }]);
    expect(get).toHaveBeenCalledWith('/exercises/5/last-performance?excludeWorkoutId=7');
  });

  it('no history or a failed fetch is an empty list, so the swap still goes ahead', async () => {
    expect(await fetchLastSets(5, 7, getter(async () => ({ sets: [] })))).toEqual([]);
    expect(await fetchLastSets(5, 7, getter(fail))).toEqual([]);
  });
});
