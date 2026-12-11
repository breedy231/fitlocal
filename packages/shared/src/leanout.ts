// Lean-out progress (#132): is he getting leaner, not just lighter?
//
// "On track" = body weight trending down slowly (target ~0.5-1% of body
// weight per week) AND the main lifts holding. Waist and body fat are shown as
// trends; they don't decide on-track, because they are measured rarely.
//
// The bands below are a little wider than the 0.5-1% target, so day-to-day
// water swings don't flip the status.

import type { GoalMode, TrainingModeStatus } from './nutrition.js';
import { KG_TO_LBS } from './units.js';

/** Weekly change as % of body weight. Negative = losing. */
export const LEANOUT_RATE_TOO_FAST_PCT = -1.25;
export const LEANOUT_RATE_ON_TRACK_MAX_PCT = -0.4;
export const LEANOUT_RATE_GAINING_PCT = 0.25;
/**
 * Goal 'cut' (target 1-1.5 lb a week) is judged in lb a week, not % of body
 * weight, so the bands mean the same at any weight. Negative = losing. Wider
 * than the target so water swings don't flip the status. The rate is rounded to
 * 0.1 lb before it is compared, so -0.75 rounds to -0.8 (on track) and -2.05 to
 * -2.1 (too fast).
 */
export const CUT_RATE_TOO_FAST_LB = -2.0;
export const CUT_RATE_ON_TRACK_MAX_LB = -0.75;
export const CUT_RATE_GAINING_LB = 0.5;
/** Goal 'cut': runs a week the generator aims for (spec 28). */
export const CUT_RUNS_PER_WEEK = 3;
/** A main lift "drops" when its recent best estimated 1-rep max is this far below its baseline. */
export const LIFT_DROP_PCT = -5;
/** Recent window and baseline window for lifts, in days back from today. */
export const LIFT_RECENT_DAYS = 14;
export const LIFT_BASELINE_DAYS = 42;
/** Weight readings older than this (vs today) make the weight trend stale. */
export const WEIGHT_STALE_DAYS = 7;
/** Waist / body-fat change is measured against a reading at least this much older. */
export const MEASURE_MIN_SPAN_DAYS = 21;
/** Maintenance estimate (spec 27): window, in days, ending yesterday. */
export const INTAKE_WINDOW_DAYS = 28;
/** A day with fewer calories than this is treated as not logged. */
export const INTAKE_MIN_LOGGED_KCAL = 1200;
/** Logged days needed in the window before the estimate is trusted. */
export const INTAKE_MIN_LOGGED_DAYS = 21;
/** Weigh-ins needed at each end (first 7 and last 7 days of the window). */
export const INTAKE_MIN_WEIGH_INS = 2;
/** Energy in a pound of body weight change, kcal. */
const KCAL_PER_LB = 3500;
/** Floor for the suggested daily target, kcal. */
const SUGGESTED_TARGET_FLOOR_KCAL = 1700;
/** Deficit the suggested target aims for, kcal under maintenance. */
const SUGGESTED_DEFICIT_KCAL = 600;

export type WeightPace = 'on_track' | 'too_fast' | 'too_slow' | 'gaining' | 'not_enough_data';
export type LiftStatus = 'holding' | 'dropping';

export interface LeanoutWeight {
  latestKg: number | null;
  latestDate: string | null;
  /** 7-day average now vs 7-day average two weeks earlier, per week, as % of body weight. */
  weeklyRatePct: number | null;
  /** Same change in lb per week (rounded to 0.1, never -0). Goal 'cut' is judged on this. */
  weeklyRateLb: number | null;
  pace: WeightPace;
}

export interface LeanoutMeasure {
  latest: number | null;
  latestDate: string | null;
  /** Change vs the latest reading at least MEASURE_MIN_SPAN_DAYS older; null when none. */
  change: number | null;
  sinceDate: string | null;
}

export interface LeanoutLift {
  exerciseId: number;
  name: string;
  baselineE1rmKg: number;
  recentE1rmKg: number;
  changePct: number;
  status: LiftStatus;
}

/** One day of logged intake and weight, from health_snapshots. */
export interface IntakeDay {
  date: string;
  calories: number | null;
  bodyWeightKg: number | null;
}

export type MaintenanceReason = 'not_enough_logged_days' | 'not_enough_weigh_ins';

export interface MaintenanceEstimate {
  windowDays: number;
  loggedDays: number;
  /** Mean calories over logged days; null when none. */
  avgLoggedCalories: number | null;
  /** Mean weight of the last 7 days minus the first 7 days of the window, lb; null when an end has too few weigh-ins. */
  weightChangeLb: number | null;
  /** kcal/day, nearest 10. Null unless the data can be trusted (see `reason`). */
  estimatedMaintenance: number | null;
  /** kcal/day, nearest 50, never below 1,700. Null with estimatedMaintenance. */
  suggestedTargetCalories: number | null;
  /** Why the estimate is null; null when it is set. */
  reason: MaintenanceReason | null;
}

export interface LeanoutStatus {
  today: string;
  mode: TrainingModeStatus;
  /** Copy of mode.goal: which pace bands judged `weight.pace`. */
  goal: GoalMode | null;
  weight: LeanoutWeight;
  /** Real maintenance from logged intake and the weight trend. Advice only; no stored target changes. */
  intake: MaintenanceEstimate;
  /** Goal 'cut' only: days this week (Mon..today) with a run; null for any other goal. */
  runsThisWeek: number | null;
  waistCm: LeanoutMeasure;
  bodyFatPct: LeanoutMeasure;
  /** Main lifts with data in both windows. */
  lifts: LeanoutLift[];
  /** true/false when weight pace and at least one lift can be judged; else null. */
  onTrack: boolean | null;
}

export interface MeasureRow {
  date: string;
  value: number;
}

export interface LiftSession {
  exerciseId: number;
  name: string;
  date: string;
  /** Best estimated 1-rep max of the session. */
  e1rmKg: number;
}

function dayNumber(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

function avg(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * Rounds a lb/week rate to 0.1, halves away from zero (so -0.75 and +0.75 round
 * alike; plain Math.round sends -0.75 to -0.7). The 1e-9 absorbs float noise from
 * the kg round trip. `+ 0` turns a rounded -0 into 0.
 */
function roundLb(x: number): number {
  return (Math.sign(x) * Math.round(Math.abs(x) * 10 + 1e-9)) / 10 + 0;
}

/**
 * Weight pace from daily weigh-ins (any order). Compares the mean of the 7 days
 * ending at the latest weigh-in with the mean of the 7 days ending 14 days
 * earlier, so one heavy or light morning can't decide the pace. Each window
 * needs at least 2 weigh-ins. Goal 'cut' judges the rounded lb/week rate against
 * the lb bands; anything else judges the rounded % rate against the lean-out bands.
 */
export function computeWeightPace(rows: MeasureRow[], today: string, goal?: GoalMode | null): LeanoutWeight {
  const sorted = [...rows].filter(r => r.value > 0).sort((a, b) => a.date.localeCompare(b.date));
  const none = { weeklyRatePct: null, weeklyRateLb: null, pace: 'not_enough_data' as const };
  if (sorted.length === 0) return { latestKg: null, latestDate: null, ...none };
  const latest = sorted[sorted.length - 1];
  const base = { latestKg: latest.value, latestDate: latest.date };
  const end = dayNumber(latest.date);
  if (dayNumber(today) - end > WEIGHT_STALE_DAYS) return { ...base, ...none };

  const window = (endDay: number) => sorted.filter(r => {
    const d = dayNumber(r.date);
    return d <= endDay && d > endDay - 7;
  }).map(r => r.value);
  const recent = window(end);
  const prior = window(end - 14);
  if (recent.length < 2 || prior.length < 2) return { ...base, ...none };

  const priorAvg = avg(prior);
  const changeKg = avg(recent) - priorAvg; // over two weeks
  const ratePct = Math.round(((changeKg / priorAvg / 2) * 100) * 100) / 100;
  const rateLb = roundLb((changeKg * KG_TO_LBS) / 2);
  const [rate, tooFast, onTrackMax, gaining] = goal === 'cut'
    ? [rateLb, CUT_RATE_TOO_FAST_LB, CUT_RATE_ON_TRACK_MAX_LB, CUT_RATE_GAINING_LB]
    : [ratePct, LEANOUT_RATE_TOO_FAST_PCT, LEANOUT_RATE_ON_TRACK_MAX_PCT, LEANOUT_RATE_GAINING_PCT];
  let pace: WeightPace;
  if (rate < tooFast) pace = 'too_fast';
  else if (rate <= onTrackMax) pace = 'on_track';
  else if (rate <= gaining) pace = 'too_slow';
  else pace = 'gaining';
  return { ...base, weeklyRatePct: ratePct, weeklyRateLb: rateLb, pace };
}

/** Latest reading, and its change vs the newest reading at least MEASURE_MIN_SPAN_DAYS older. */
export function computeMeasureTrend(rows: MeasureRow[], digits = 1): LeanoutMeasure {
  const sorted = [...rows].filter(r => r.value > 0).sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return { latest: null, latestDate: null, change: null, sinceDate: null };
  const latest = sorted[sorted.length - 1];
  const cutoff = dayNumber(latest.date) - MEASURE_MIN_SPAN_DAYS;
  const older = sorted.filter(r => dayNumber(r.date) <= cutoff);
  const since = older.length ? older[older.length - 1] : null;
  const f = 10 ** digits;
  return {
    latest: latest.value,
    latestDate: latest.date,
    change: since ? Math.round((latest.value - since.value) * f) / f : null,
    sinceDate: since?.date ?? null,
  };
}

/**
 * Lift retention: per exercise, best e1RM in the last LIFT_RECENT_DAYS vs best
 * e1RM in the window before it (back to LIFT_BASELINE_DAYS). Main lifts = the
 * `maxLifts` exercises with the most sessions in the whole window that have
 * data in both parts.
 */
export function computeLiftRetention(sessions: LiftSession[], today: string, maxLifts = 5): LeanoutLift[] {
  const t = dayNumber(today);
  const byExercise = new Map<number, { name: string; recent: number[]; baseline: number[] }>();
  for (const s of sessions) {
    const ago = t - dayNumber(s.date);
    if (ago < 0 || ago >= LIFT_BASELINE_DAYS || !(s.e1rmKg > 0)) continue;
    const e = byExercise.get(s.exerciseId) ?? { name: s.name, recent: [], baseline: [] };
    (ago < LIFT_RECENT_DAYS ? e.recent : e.baseline).push(s.e1rmKg);
    byExercise.set(s.exerciseId, e);
  }
  return [...byExercise.entries()]
    .filter(([, e]) => e.recent.length > 0 && e.baseline.length > 0)
    .sort((a, b) => (b[1].recent.length + b[1].baseline.length) - (a[1].recent.length + a[1].baseline.length)
      || a[1].name.localeCompare(b[1].name))
    .slice(0, maxLifts)
    .map(([exerciseId, e]) => {
      const baselineE1rmKg = Math.round(Math.max(...e.baseline) * 10) / 10;
      const recentE1rmKg = Math.round(Math.max(...e.recent) * 10) / 10;
      const changePct = Math.round(((recentE1rmKg - baselineE1rmKg) / baselineE1rmKg) * 1000) / 10;
      return {
        exerciseId, name: e.name, baselineE1rmKg, recentE1rmKg, changePct,
        status: changePct < LIFT_DROP_PCT ? 'dropping' : 'holding',
      };
    });
}

/**
 * Maintenance calories from what was logged and what the scale did, over the
 * INTAKE_WINDOW_DAYS before `today` (today is excluded: its log is partial).
 * maintenance = average logged intake - (weight change in lb * 3500 / days
 * between the midpoints of the first and last 7 days). Null (with a reason) when
 * logging is too thin to trust: fewer than 21 logged days, or fewer than 2
 * weigh-ins at either end. Rows may come in any order.
 */
export function estimateMaintenance(days: IntakeDay[], today: string): MaintenanceEstimate {
  const t = dayNumber(today);
  const inWindow = days.filter(d => {
    const ago = t - dayNumber(d.date);
    return ago >= 1 && ago <= INTAKE_WINDOW_DAYS;
  });

  const logged = inWindow.filter(d => d.calories != null && d.calories >= INTAKE_MIN_LOGGED_KCAL);
  const avgLogged = logged.length ? avg(logged.map(d => d.calories!)) : null;
  const base = {
    windowDays: INTAKE_WINDOW_DAYS,
    loggedDays: logged.length,
    avgLoggedCalories: avgLogged == null ? null : Math.round(avgLogged),
  };
  const nulls = { estimatedMaintenance: null, suggestedTargetCalories: null };

  // Last 7 days of the window: 1-7 days ago. First 7: 22-28 days ago.
  const weighIns = (minAgo: number, maxAgo: number) => inWindow
    .filter(d => d.bodyWeightKg != null && d.bodyWeightKg > 0
      && t - dayNumber(d.date) >= minAgo && t - dayNumber(d.date) <= maxAgo)
    .map(d => d.bodyWeightKg!);
  const lastWeights = weighIns(1, 7);
  const firstWeights = weighIns(INTAKE_WINDOW_DAYS - 6, INTAKE_WINDOW_DAYS);
  const weightsOk = lastWeights.length >= INTAKE_MIN_WEIGH_INS && firstWeights.length >= INTAKE_MIN_WEIGH_INS;
  const weightChangeLb = weightsOk ? (avg(lastWeights) - avg(firstWeights)) * KG_TO_LBS : null;
  // Shown rounded to 0.1 lb (+ 0 avoids -0); the estimate below uses the unrounded value.
  // Kept even when logged days are too few, so the UI can still show the weight change.
  const shownChange = weightChangeLb == null ? null : Math.round(weightChangeLb * 10) / 10 + 0;

  if (avgLogged == null || logged.length < INTAKE_MIN_LOGGED_DAYS) {
    return { ...base, weightChangeLb: shownChange, ...nulls, reason: 'not_enough_logged_days' };
  }
  if (weightChangeLb == null) {
    return { ...base, weightChangeLb: null, ...nulls, reason: 'not_enough_weigh_ins' };
  }

  // Midpoints of the two 7-day ends: 4 days ago (days 1-7) and 25 days ago (days 22-28).
  const lastMid = 4;
  const firstMid = INTAKE_WINDOW_DAYS - 3;
  const spanDays = firstMid - lastMid; // 21
  const maintenance = Math.round((avgLogged - (weightChangeLb * KCAL_PER_LB) / spanDays) / 10) * 10;
  const target = Math.max(SUGGESTED_TARGET_FLOOR_KCAL, Math.round((maintenance - SUGGESTED_DEFICIT_KCAL) / 50) * 50);
  return { ...base, weightChangeLb: shownChange, estimatedMaintenance: maintenance, suggestedTargetCalories: target, reason: null };
}

export function computeLeanoutStatus(input: {
  today: string;
  mode: TrainingModeStatus;
  weights: MeasureRow[];
  waists: MeasureRow[];
  bodyFats: MeasureRow[];
  liftSessions: LiftSession[];
  /** Daily intake and weight for the maintenance estimate; omitted = no data. */
  intakeDays?: IntakeDay[];
  /** Runs this week, computed by the caller (it needs the database); omit unless the goal is 'cut'. */
  runsThisWeek?: number | null;
}): LeanoutStatus {
  const weight = computeWeightPace(input.weights, input.today, input.mode.goal);
  const lifts = computeLiftRetention(input.liftSessions, input.today);
  const onTrack = weight.pace === 'not_enough_data' || lifts.length === 0
    ? null
    : weight.pace === 'on_track' && lifts.every(l => l.status === 'holding');
  return {
    today: input.today,
    mode: input.mode,
    goal: input.mode.goal,
    weight,
    intake: estimateMaintenance(input.intakeDays ?? [], input.today),
    runsThisWeek: input.runsThisWeek ?? null,
    waistCm: computeMeasureTrend(input.waists),
    bodyFatPct: computeMeasureTrend(input.bodyFats),
    lifts,
    onTrack,
  };
}
