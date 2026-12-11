// Wording and numbers for the home card's cut branch and the generate-page
// banner (spec 29). Pure, so it is unit tested; the components only render it.
import {
  CUT_RUNS_PER_WEEK,
  INTAKE_MIN_LOGGED_DAYS,
  KG_TO_LBS,
  type GeneratedWorkout,
  type GoalMode,
  type LeanoutStatus,
  type LeanoutWeight,
  type MaintenanceEstimate,
  type WeightPace,
} from 'fitlocal-shared';

export function cardTitle(goal: GoalMode | null | undefined): string {
  return goal === 'cut' ? 'Cut' : 'Lean-out';
}

const PACE: Record<WeightPace, { label: string; color: string }> = {
  on_track: { label: 'On pace', color: '#22c55e' },
  too_fast: { label: 'Losing too fast', color: '#ef4444' },
  too_slow: { label: 'Weight flat', color: '#f59e0b' },
  gaining: { label: 'Gaining', color: '#f59e0b' },
  not_enough_data: { label: 'Not enough weigh-ins', color: '#737373' },
};

export function paceLabelFor(goal: GoalMode | null | undefined, pace: WeightPace): { label: string; color: string } {
  if (goal === 'cut' && pace === 'too_slow') {
    return { ...PACE.too_slow, label: 'Too slow, aim for 1-1.5 lb a week' };
  }
  return PACE[pace];
}

export function paceGoalHint(goal: GoalMode | null | undefined): string {
  return goal === 'cut' ? 'goal 1-1.5 lb/wk' : 'goal −0.5 to −1%/wk';
}

const runsWording = (done: number, target: number) => `Runs this week: ${done} of ${target}`;

/**
 * Weekly weight change in lb for a cut, so it reads in the same unit as the
 * 1-1.5 lb goal. Uses the API's `weeklyRateLb` (the number the pace was judged
 * on); falls back to the % rate applied to the latest weight when an older API
 * doesn't send it. Null when unknown.
 */
export function weeklyRateLb(
  weight: Pick<LeanoutWeight, 'latestKg' | 'weeklyRatePct'> & Partial<Pick<LeanoutWeight, 'weeklyRateLb'>>,
): number | null {
  if (weight.weeklyRateLb != null) return weight.weeklyRateLb;
  if (weight.latestKg == null || weight.weeklyRatePct == null) return null;
  // `+ 0` turns a rounded -0 into 0 so the card never shows "-0.0".
  return Math.round(((weight.latestKg * weight.weeklyRatePct) / 100) * KG_TO_LBS * 10) / 10 + 0;
}

/** "Runs this week: N of 3" while a cut is on; null otherwise (lean-out, pending, or no count). */
export function runsLine(status: Pick<LeanoutStatus, 'goal' | 'mode' | 'runsThisWeek'>): string | null {
  if (status.goal !== 'cut' || status.mode.mode !== 'leanout' || status.runsThisWeek == null) return null;
  return runsWording(status.runsThisWeek, CUT_RUNS_PER_WEEK);
}

const kcal = (n: number) => `${n.toLocaleString('en-US')} kcal`;

/** The Intake block: real maintenance when it can be trusted, else what is missing, in plain words. */
export function intakeBlock(
  intake: MaintenanceEstimate,
  currentTargetCalories: number | null,
): { headline: string; detail: string | null } {
  if (intake.estimatedMaintenance != null && intake.suggestedTargetCalories != null) {
    return {
      headline: `Real maintenance ≈ ${kcal(intake.estimatedMaintenance)}. Suggested target: ${kcal(intake.suggestedTargetCalories)}`,
      detail: currentTargetCalories != null ? `Current target: ${kcal(currentTargetCalories)}` : 'No target set yet',
    };
  }
  if (intake.reason === 'not_enough_weigh_ins') {
    return {
      headline: 'Need at least 2 weigh-ins in the first 7 days and 2 in the last 7 days of the past 4 weeks to get your real maintenance',
      detail: null,
    };
  }
  return {
    headline: `Log every meal for 3 weeks to get your real maintenance (${intake.loggedDays} of ${INTAKE_MIN_LOGGED_DAYS} days logged)`,
    detail: null,
  };
}

/** Generate-page banner for a cut; null when the workout carries no run counts. */
export function cutBannerText(w: Pick<GeneratedWorkout, 'runsThisWeek' | 'runsTarget'>): string | null {
  if (w.runsThisWeek == null || w.runsTarget == null) return null;
  return `Cut: lifts stay heavy. ${runsWording(w.runsThisWeek, w.runsTarget)}`;
}
