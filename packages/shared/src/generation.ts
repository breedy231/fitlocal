/**
 * Generator response shapes — /generate-workout and /generate-workout/replace.
 */

import type { ProgressionDirective } from './exercises.js';
import type { TrainingMode } from './nutrition.js';

export interface GeneratedExercise {
  id: number;
  name: string;
  suggestedSets: number;
  suggestedReps: number;
  suggestedWeightKg: number;
  /** 999 means never done; show as "never". */
  lastPerformedDaysAgo: number;
  isFocus: boolean;
  isCardio: boolean;
  suggestedDurationSec?: number;
  restSeconds: number;
  progression?: ProgressionDirective;
  /** Set when `progression` is 'deload' because of time off, not missed reps. */
  layoffDays?: number;
  repRange?: { min: number; max: number };
  supersetGroup?: number;
}

/** GET /generate-workout response. */
export interface GeneratedWorkout {
  dayType: string;
  globalModifier: number;
  isInCut: boolean;
  /** Mode the generator applied (#132). Optional only for cached responses from older servers. */
  trainingMode?: TrainingMode;
  /** Present when calorie deficit caused volume reduction. Value 0–20 (percentage points). */
  volumeReductionPct?: number;
  programDriven?: boolean;
  /** Label of the active injury restriction, when one filtered this workout. */
  injuryLabel?: string;
  /** Program-day exercises dropped by the injury restriction. */
  injuryRemoved?: string[];
  /** Goal 'cut' only: days this week (Mon..today) with a run, and the weekly target (spec 28). */
  runsThisWeek?: number;
  runsTarget?: number;
  exercises: GeneratedExercise[];
}

/** GET /generate-workout/replace — alternatives for one exercise. */
export interface GeneratedAlternative {
  id: number;
  name: string;
  suggestedSets: number;
  suggestedReps: number;
  suggestedWeightKg: number;
  /** 999 means never done; show as "never". */
  lastPerformedDaysAgo: number;
  isFocus: boolean;
  isCardio: boolean;
  restSeconds: number;
  progression: ProgressionDirective;
  layoffDays?: number;
  repRange: { min: number; max: number };
  /** Set on swap alternatives (GET /generate-workout/replace) so a swap keeps its muscle data client-side. */
  primaryMuscles?: string[];
}
export interface GenerateReplaceResponse {
  alternatives: GeneratedAlternative[];
}
