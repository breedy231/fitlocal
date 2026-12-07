// Swap / add / reorder rules for the workout log page, kept pure so they are
// unit-tested without the page. The request bodies built here are the ones
// packages/api/src/routes/log-flow.test.ts pins against the API.
import type { GeneratedAlternative } from 'fitlocal-shared';
import type { LogExercise, SetData } from './log-types';
import { isMobilityExercise } from './mobility-groups';

export type SwapCandidates = GeneratedAlternative[] | 'loading' | undefined;

/** Rest between sets when an exercise has no usable rest time of its own. */
const DEFAULT_REST_SECONDS = 60;

/** How many alternatives the inline swap panel offers. */
export const SWAP_CANDIDATE_LIMIT = 3;

/**
 * GET path for an exercise's swap alternatives, excluding every other exercise
 * already in the workout so a swap can't create a duplicate.
 */
export function swapCandidatesPath(exercises: { exerciseId: number }[], exerciseId: number): string {
  const excludeIds = exercises
    .filter((e) => e.exerciseId !== exerciseId)
    .map((e) => e.exerciseId)
    .join(',');
  return `/generate-workout/replace?exerciseId=${exerciseId}${excludeIds ? `&excludeIds=${excludeIds}` : ''}`;
}

/**
 * Whether opening the swap panel must fetch candidates. Exercises swapped or
 * added mid-workout were never prefetched (otherwise the panel sits on
 * "Loading…" forever, #137), and an earlier failed/empty fetch is retried.
 * A fetch already in flight is left alone.
 */
export function needsCandidateLoad(cached: SwapCandidates): boolean {
  return cached === undefined || (Array.isArray(cached) && cached.length === 0);
}

export interface ExerciseSetsBody {
  exerciseId: number;
  displayOrder: number;
  supersetGroup?: number | null;
  swapReason?: string | null;
  sets: { reps: number | null; weightKg: number }[];
  replaceWorkoutExerciseId?: number;
}

/**
 * Body for the atomic swap (POST /workouts/:id/exercises): the server creates
 * the new exercise + sets and deletes the old one in a single transaction. The
 * new sets match the old set count, using last-performance reps and weights
 * where there is history and the old reps at weight 0 where there isn't.
 * The server puts the new exercise in the replaced exercise's position and
 * ignores `displayOrder` on a swap (it is still sent for older servers).
 */
export function buildSwapRequest(
  old: Pick<LogExercise, 'id' | 'sets' | 'supersetGroup'>,
  index: number,
  newExerciseId: number,
  lastSets: { reps: number; weightKg: number }[],
  reason?: string,
): ExerciseSetsBody {
  return {
    exerciseId: newExerciseId,
    displayOrder: old.sets.length > 0 ? index : 0,
    supersetGroup: old.supersetGroup,
    swapReason: reason ?? null,
    sets: old.sets.map((oldSet, i) => {
      const histSet = lastSets[i];
      return { reps: histSet?.reps ?? oldSet.reps, weightKg: histSet?.weightKg ?? 0 };
    }),
    replaceWorkoutExerciseId: old.id,
  };
}

/** Body for adding an exercise mid-workout: appended, with three default sets. */
export function buildAddRequest(exerciseId: number, exerciseCount: number): ExerciseSetsBody {
  return {
    exerciseId,
    displayOrder: exerciseCount,
    sets: [0, 1, 2].map(() => ({ reps: 10, weightKg: 0 })),
  };
}

/**
 * The local entry for an exercise the server just created (swap or add): its
 * sets start unticked and the card starts open. There is no PR weight or last
 * performance until the next reload.
 *
 * restSeconds is the picked exercise's own rest time (the swap alternative or
 * search result carry it), as a reload would give. 0 means "timer off" and is
 * kept; a missing or unusable value is the 60s default.
 *
 * primaryMuscles comes from whatever the user picked (the swap alternative or
 * the search result), so the post-workout summary groups and themes the
 * exercise the same way a reload would. Unknown muscles are an empty list,
 * never undefined.
 */
export function newLocalExercise(
  created: { id: number; sets: SetData[] },
  exerciseId: number,
  name: string,
  supersetGroup: number | null | undefined,
  primaryMuscles?: string[] | null,
  restSeconds?: number | null,
): LogExercise {
  return {
    id: created.id,
    exerciseId,
    exercise: { id: exerciseId, name, primaryMuscles: Array.isArray(primaryMuscles) ? primaryMuscles : [] },
    sets: created.sets.map((s) => ({ ...s, completed: false })),
    restSeconds: typeof restSeconds === 'number' && Number.isFinite(restSeconds) && restSeconds >= 0 ? restSeconds : DEFAULT_REST_SECONDS,
    expanded: true,
    supersetGroup,
  };
}

/** Body for POST /sets when adding a set: copies the last set; a warm-up is half the weight and at most 8 reps. */
export function buildAddSetRequest(exercise: Pick<LogExercise, 'id' | 'sets'>, isWarmup: boolean) {
  const lastSet = exercise.sets[exercise.sets.length - 1];
  const workingWeight = lastSet?.weightKg ?? 0;
  return {
    workoutExerciseId: exercise.id,
    reps: isWarmup ? Math.min(lastSet?.reps ?? 10, 8) : (lastSet?.reps ?? 10),
    weightKg: isWarmup ? Math.round(workingWeight * 0.5 * 100) / 100 : workingWeight,
    isWarmup,
  };
}

/** Where a new set goes: warm-ups before the first working set, everything else at the end. */
export function insertSet<S extends { isWarmup?: boolean | number | null }>(sets: S[], newSet: S, isWarmup: boolean): S[] {
  if (isWarmup) {
    const firstWorkingIdx = sets.findIndex((s) => !s.isWarmup);
    if (firstWorkingIdx >= 0) return [...sets.slice(0, firstWorkingIdx), newSet, ...sets.slice(firstWorkingIdx)];
  }
  return [...sets, newSet];
}

type WithSets = { sets: { completed?: boolean | null }[]; exercise?: { name: string } | null };

/** Every set ticked. An exercise with no sets counts as done here (vacuously). */
export function allSetsDone(ex: WithSets): boolean {
  return ex.sets.every((s) => s.completed);
}

/**
 * Finished exercises sink below unfinished ones; order within each group is kept.
 * Stretch and foam-roll moves are left out: they keep their slots, and only the
 * lifts around them are reordered (the log page shows them in a separate section).
 */
export function sinkCompleted<E extends WithSets>(exercises: E[]): E[] {
  const lifts = exercises.filter((e) => !isMobilityExercise(e));
  const sunk = [...lifts.filter((e) => !allSetsDone(e)), ...lifts.filter((e) => allSetsDone(e))];
  let next = 0;
  return exercises.map((e) => (isMobilityExercise(e) ? e : sunk[next++]));
}
