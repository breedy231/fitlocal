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
