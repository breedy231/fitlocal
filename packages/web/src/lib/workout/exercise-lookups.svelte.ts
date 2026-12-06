// Per-exercise data the log page loads lazily: swap alternatives and recent
// history. Each factory owns a small reactive cache keyed by exercise id.
import type { ExerciseProgressionReport, GeneratedAlternative, LastPerformance } from 'fitlocal-shared';
import { api } from '$lib/api';
import { SWAP_CANDIDATE_LIMIT, needsCandidateLoad, swapCandidatesPath, type SwapCandidates } from './exercise-ops';

type Fetch = <T>(path: string) => Promise<T>;
type Listed = { exerciseId: number };

export function createSwapCandidates(get: Fetch = api) {
  let cache: Record<number, GeneratedAlternative[] | 'loading'> = $state({});

  /** Fetch alternatives for one exercise. A failed fetch reads as "none found" and is retried on next open. */
  async function load(exercises: Listed[], exerciseId: number): Promise<void> {
    try {
      cache[exerciseId] = 'loading';
      cache = { ...cache };
      const res = await get<{ alternatives: GeneratedAlternative[] }>(swapCandidatesPath(exercises, exerciseId));
      cache[exerciseId] = res.alternatives.slice(0, SWAP_CANDIDATE_LIMIT);
    } catch {
      cache[exerciseId] = [];
    }
    cache = { ...cache };
  }

  return {
    of: (exerciseId: number): SwapCandidates => cache[exerciseId],
    load,
    /** Pre-fetch for every exercise so the inline swap opens instantly. */
    prefetch: (exercises: Listed[]) => Promise.all(exercises.map((ex) => load(exercises, ex.exerciseId))),
    /** On opening the swap panel: load what was never prefetched (see needsCandidateLoad). */
    ensure(exercises: Listed[], exerciseId: number): void {
      if (needsCandidateLoad(cache[exerciseId])) void load(exercises, exerciseId);
    },
  };
}

export type HistoryPoint = ExerciseProgressionReport['dataPoints'][number];

export function createExerciseHistory(get: Fetch = api) {
  let cache: Record<number, HistoryPoint[] | 'loading'> = $state({});

  return {
    of: (exerciseId: number): HistoryPoint[] | 'loading' | undefined => cache[exerciseId],
    /** Show the last 5 sessions, or hide them when already shown. A failed fetch leaves the panel closed. */
    async toggle(exerciseId: number): Promise<void> {
      if (cache[exerciseId]) {
        delete cache[exerciseId];
        cache = { ...cache };
        return;
      }
      cache[exerciseId] = 'loading';
      cache = { ...cache };
      try {
        const res = await get<ExerciseProgressionReport>(`/reports/exercise-progression?exerciseId=${exerciseId}`);
        cache[exerciseId] = res.dataPoints.slice(-5);
      } catch {
        delete cache[exerciseId];
      }
      cache = { ...cache };
    },
  };
}

/**
 * Attach each exercise's last performance (from before this workout), in
 * parallel. No history, or a failed fetch, leaves the exercise as it is.
 */
export async function loadAllLastPerformance(
  exercises: { exerciseId: number; lastPerformance?: LastPerformance | null }[],
  workoutId: number,
  get: Fetch = api,
): Promise<void> {
  await Promise.all(exercises.map(async (ex) => {
    try {
      const perf = await get<LastPerformance>(`/exercises/${ex.exerciseId}/last-performance?excludeWorkoutId=${workoutId}`);
      if (perf.sets.length > 0) ex.lastPerformance = perf;
    } catch { /* no history — that's fine */ }
  }));
}

/** Last-performance sets for one exercise, to pre-fill a swap. No history or a failed fetch is an empty list. */
export async function fetchLastSets(exerciseId: number, workoutId: number, get: Fetch = api): Promise<{ reps: number; weightKg: number }[]> {
  try {
    const perf = await get<{ sets: { reps: number; weightKg: number }[] }>(`/exercises/${exerciseId}/last-performance?excludeWorkoutId=${workoutId}`);
    return perf.sets;
  } catch {
    return [];
  }
}
