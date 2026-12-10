// The generate page's "+ Add cardio": add a real cardio exercise from the
// catalog to the generated workout. (It used to add a placeholder with id 0,
// which POST /workouts/start refuses.)
import { CARDIO_PATTERN, MOBILITY_PATTERN, type GeneratedExercise } from 'fitlocal-shared';

/** A cardio exercise not already in the workout: a treadmill if there is one, else the first other. */
export function pickCardioExercise<T extends { id: number; name: string }>(catalog: T[], excludeIds: number[]): T | null {
  const candidates = catalog.filter((e) => e.id > 0 && !excludeIds.includes(e.id) && CARDIO_PATTERN.test(e.name) && !MOBILITY_PATTERN.test(e.name));
  return candidates.find((e) => /treadmill/i.test(e.name)) ?? candidates[0] ?? null;
}

/** The 45-minute block the button adds (the per-session cardio target). */
export function cardioBlockToAdd(exercise: { id: number; name: string }): GeneratedExercise {
  return {
    id: exercise.id, name: exercise.name, suggestedSets: 1, suggestedReps: 1, suggestedWeightKg: 0,
    lastPerformedDaysAgo: 0, isFocus: false, isCardio: true, suggestedDurationSec: 2700, restSeconds: 0,
  };
}
