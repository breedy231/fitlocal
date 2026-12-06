// Shapes the workout log page (routes/log/[id]) keeps in memory: the server's
// workout plus client-only fields (expanded, prWeightKg, isPR).
import type { LastPerformance } from 'fitlocal-shared';
import type { WorkoutExerciseLike } from './ExerciseCard.svelte';
import type { WorkoutSet } from './SetRow.svelte';

export type SetData = WorkoutSet;

export interface LogExercise extends WorkoutExerciseLike {
  exerciseId: number;
  sets: SetData[];
  lastPerformance?: LastPerformance | null;
}

export interface LogWorkout {
  id: number;
  date: string;
  notes?: string;
  startedAt?: string | null;
  exercises: LogExercise[];
}
