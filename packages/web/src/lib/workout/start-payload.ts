// The `exercises` part of a POST /workouts/start body for a generated workout.
// Shared by every place that starts one (generate page, its Quick Start, and
// the home page's quick start) so they cannot drift apart.
import { CARDIO_PATTERN, type GeneratedExercise } from 'fitlocal-shared';

export interface StartExercise {
  exerciseId: number;
  displayOrder: number;
  supersetGroup: number | null;
  sets: { reps: number; weightKg: number }[];
}

/**
 * Reps to start a generated exercise's sets with. A cardio set's reps are its
 * minutes; the generator gives cardio `suggestedReps: 1` and carries the plan
 * in `suggestedDurationSec`, so the planned minutes come from there.
 */
export function plannedReps(ex: GeneratedExercise): number {
  const isCardio = ex.isCardio || CARDIO_PATTERN.test(ex.name);
  if (isCardio && ex.suggestedDurationSec) return Math.max(1, Math.round(ex.suggestedDurationSec / 60));
  return ex.suggestedReps;
}

export function startExercisesFromGenerated(exercises: GeneratedExercise[]): StartExercise[] {
  return exercises.map((ex, i) => ({
    exerciseId: ex.id,
    displayOrder: i,
    supersetGroup: ex.supersetGroup ?? null,
    sets: Array.from({ length: ex.suggestedSets }, () => ({ reps: plannedReps(ex), weightKg: ex.suggestedWeightKg })),
  }));
}

// --- Program and routine starts ---

/** The generator's cardio block for a default (60-minute) session, used when a plan names no duration. */
export const DEFAULT_CARDIO_MINUTES = 15;

/** A plan's rep target ("12", "AMRAP") as a number: AMRAP starts at 1, missing or junk at 10. */
export function parseTargetReps(reps: string | null | undefined): number {
  if (!reps) return 10;
  if (/amrap/i.test(reps)) return 1;
  const num = parseInt(reps);
  return isNaN(num) ? 10 : num;
}

/** A program or routine exercise, with the suggestions the API attached and its exercise id resolved. */
export interface PlanExercise {
  exerciseId: number;
  exerciseName: string;
  targetSets?: number | null;
  targetReps?: string | null;
  suggestedReps?: number | null;
  suggestedWeightKg?: number | null;
}

/**
 * Planned minutes for a program or routine exercise that is cardio (by
 * CARDIO_PATTERN): the plan's number ("30", "20 min") or the default block.
 * Null for anything that is not cardio. The preview and Start both use this.
 */
export function planCardioMinutes(ex: Pick<PlanExercise, 'exerciseName' | 'targetReps'>): number | null {
  if (!CARDIO_PATTERN.test(ex.exerciseName)) return null;
  const planned = parseInt(ex.targetReps ?? '');
  return Number.isFinite(planned) && planned > 0 ? planned : DEFAULT_CARDIO_MINUTES;
}

/**
 * The `exercises` part of a POST /workouts/start body for a program day or a
 * routine. Cardio (by CARDIO_PATTERN) is one set whose reps are minutes: the
 * plan's number ("30", "20 min") or the default block. The API's suggestedReps
 * is not used for cardio; progression has no rep target there and returns 1.
 * Everything else: targetSets (3 when unset) sets of the suggested reps, else
 * the plan's target via `targetRepsOf`.
 */
export function startExercisesFromPlan(
  exercises: PlanExercise[],
  targetRepsOf: (targetReps: string | null | undefined) => number = parseTargetReps,
): { exerciseId: number; displayOrder: number; sets: { reps: number; weightKg: number }[] }[] {
  return exercises.map((ex, i) => {
    const minutes = planCardioMinutes(ex);
    if (minutes !== null) {
      return { exerciseId: ex.exerciseId, displayOrder: i, sets: [{ reps: minutes, weightKg: 0 }] };
    }
    return {
      exerciseId: ex.exerciseId,
      displayOrder: i,
      sets: Array.from({ length: ex.targetSets || 3 }, () => ({
        reps: ex.suggestedReps ?? targetRepsOf(ex.targetReps),
        weightKg: ex.suggestedWeightKg ?? 0,
      })),
    };
  });
}
