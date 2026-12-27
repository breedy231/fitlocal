// The generate page's "+ Add cardio": add a real cardio exercise from the
// catalog to the generated workout. (It used to add a placeholder with id 0,
// which POST /workouts/start refuses.)
import { CARDIO_PATTERN, MOBILITY_PATTERN, type GeneratedExercise } from 'fitlocal-shared';
import { type StartExercise } from './start-payload';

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

/** The generate page's cardio-only buttons. `name` is the catalog's exact exercise name. */
export const CARDIO_ONLY_CHOICES = [
  { label: 'Walk', name: 'Walking - Treadmill' },
  { label: 'Run', name: 'Running - Treadmill' },
  { label: 'Elliptical', name: 'Elliptical' },
  { label: 'Bike', name: 'Cycling - Stationary' },
  { label: 'Stairs', name: 'Stair Stepper' },
  { label: 'Row', name: 'Rowing' },
] as const;

/** Minutes a cardio-only session starts with: the chosen session length, up to the 45-minute target. */
export function cardioOnlyMinutes(sessionMinutes: number): number {
  return Math.min(sessionMinutes, 45);
}

/** The `exercises` part of POST /workouts/start for a cardio-only session: one set, reps are its minutes. */
export function cardioOnlyStart(exerciseId: number, minutes: number): StartExercise[] {
  return [{ exerciseId, displayOrder: 0, supersetGroup: null, sets: [{ reps: minutes, weightKg: 0 }] }];
}
