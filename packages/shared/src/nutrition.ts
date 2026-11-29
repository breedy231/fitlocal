/**
 * Nutrition / goals / cut-progress response shapes.
 */

/** GET /goals and PUT /goals. */
export interface UserGoals {
  maintenanceCalories: number | null;
  targetCalories: number | null;
  targetProteinG: number | null;
  targetWeightKg: number | null;
  cutStartDate: string | null;
  cutEndDate: string | null;
  /** 'leanout' = lose fat, keep muscle (#132). Null = no goal mode; the legacy cut dates still apply. */
  goalMode: GoalMode | null;
  /** First day the goal mode applies (YYYY-MM-DD). Null = applies now. */
  goalModeStartDate: string | null;
  maxHr?: number | null;
}

export type GoalMode = 'leanout';

/**
 * How the generator trains today, after every rule is applied:
 * - 'cut': dated cut window (legacy): extra cardio, no progression.
 * - 'leanout': keep loads heavy, slow progression, one low-impact cardio.
 * - 'normal': neither.
 */
export type TrainingMode = 'normal' | 'cut' | 'leanout';

/** GET /goals/training-mode */
export interface TrainingModeStatus {
  mode: TrainingMode;
  /** Lean-out is set but not on yet. */
  pending: null | { reason: 'starts_later'; startDate: string } | { reason: 'reentry'; week: number; totalWeeks: number };
}

/** GET /goals/daily-nutrition — today's intake vs targets. */
export interface NutritionData {
  date?: string;
  snapshotDate?: string;
  isStale?: boolean;
  calories: { current: number | null; target: number | null };
  protein: { current: number | null; target: number | null };
  isInCut: boolean;
  deficitMagnitude: number | null;
  deficitPct: number | null;
}

export interface WeightTrendPoint {
  date: string;
  rawKg: number;
  trendKg: number;
}

/** GET /goals/weight-trend */
export interface WeightTrend {
  points: WeightTrendPoint[];
  weeklyRateLbs: number | null;
  targetWeightKg: number | null;
  cutStartDate: string | null;
  cutEndDate: string | null;
}

/** GET /goals/weekly-progress */
export type WeeklyProgress =
  | {
      isInCut: false;
    }
  | {
      isInCut: true;
      week: {
        avgCalories: number | null;
        avgDeficit: number | null;
        targetDeficit: number;
        daysLogged: number;
      };
      weight: {
        currentTrendLbs: number | null;
        changeLbs: number | null;
        weeklyTargetLbs: number | null;
      };
      pace: 'on_track' | 'ahead' | 'behind' | null;
    };
