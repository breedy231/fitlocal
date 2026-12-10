// Lean-out progress (#132): is he getting leaner, not just lighter?
//
// "On track" = body weight trending down slowly (target ~0.5-1% of body
// weight per week) AND the main lifts holding. Waist and body fat are shown as
// trends; they don't decide on-track, because they are measured rarely.
//
// The bands below are a little wider than the 0.5-1% target, so day-to-day
// water swings don't flip the status.

import type { GoalMode, TrainingModeStatus } from './nutrition.js';

/** Weekly change as % of body weight. Negative = losing. */
export const LEANOUT_RATE_TOO_FAST_PCT = -1.25;
export const LEANOUT_RATE_ON_TRACK_MAX_PCT = -0.4;
export const LEANOUT_RATE_GAINING_PCT = 0.25;
/** Goal 'cut' (1-1.5 lb a week) is judged on a faster pace. Same meaning as the lean-out bands above. */
export const CUT_RATE_TOO_FAST_PCT = -1.25;
export const CUT_RATE_ON_TRACK_MAX_PCT = -0.5;
export const CUT_RATE_GAINING_PCT = 0.25;
/** A main lift "drops" when its recent best estimated 1-rep max is this far below its baseline. */
export const LIFT_DROP_PCT = -5;
/** Recent window and baseline window for lifts, in days back from today. */
export const LIFT_RECENT_DAYS = 14;
export const LIFT_BASELINE_DAYS = 42;
/** Weight readings older than this (vs today) make the weight trend stale. */
export const WEIGHT_STALE_DAYS = 7;
/** Waist / body-fat change is measured against a reading at least this much older. */
export const MEASURE_MIN_SPAN_DAYS = 21;

export type WeightPace = 'on_track' | 'too_fast' | 'too_slow' | 'gaining' | 'not_enough_data';
export type LiftStatus = 'holding' | 'dropping';

export interface LeanoutWeight {
  latestKg: number | null;
  latestDate: string | null;
  /** 7-day average now vs 7-day average two weeks earlier, per week, as % of body weight. */
  weeklyRatePct: number | null;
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

export interface LeanoutStatus {
  today: string;
  mode: TrainingModeStatus;
  /** Copy of mode.goal: which pace bands judged `weight.pace`. */
  goal: GoalMode | null;
  weight: LeanoutWeight;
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

function paceBands(goal: GoalMode | null | undefined) {
  return goal === 'cut'
    ? { tooFast: CUT_RATE_TOO_FAST_PCT, onTrackMax: CUT_RATE_ON_TRACK_MAX_PCT, gaining: CUT_RATE_GAINING_PCT }
    : { tooFast: LEANOUT_RATE_TOO_FAST_PCT, onTrackMax: LEANOUT_RATE_ON_TRACK_MAX_PCT, gaining: LEANOUT_RATE_GAINING_PCT };
}

/**
 * Weight pace from daily weigh-ins (any order). Compares the mean of the 7 days
 * ending at the latest weigh-in with the mean of the 7 days ending 14 days
 * earlier, so one heavy or light morning can't decide the pace. Each window
 * needs at least 2 weigh-ins. Goal 'cut' uses the cut bands; anything else the lean-out bands.
 */
export function computeWeightPace(rows: MeasureRow[], today: string, goal?: GoalMode | null): LeanoutWeight {
  const sorted = [...rows].filter(r => r.value > 0).sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return { latestKg: null, latestDate: null, weeklyRatePct: null, pace: 'not_enough_data' };
  const latest = sorted[sorted.length - 1];
  const base = { latestKg: latest.value, latestDate: latest.date };
  const end = dayNumber(latest.date);
  if (dayNumber(today) - end > WEIGHT_STALE_DAYS) return { ...base, weeklyRatePct: null, pace: 'not_enough_data' };

  const window = (endDay: number) => sorted.filter(r => {
    const d = dayNumber(r.date);
    return d <= endDay && d > endDay - 7;
  }).map(r => r.value);
  const recent = window(end);
  const prior = window(end - 14);
  if (recent.length < 2 || prior.length < 2) return { ...base, weeklyRatePct: null, pace: 'not_enough_data' };

  const priorAvg = avg(prior);
  const rate = Math.round(((avg(recent) - priorAvg) / priorAvg / 2) * 100 * 100) / 100;
  let pace: WeightPace;
  const bands = paceBands(goal);
  if (rate < bands.tooFast) pace = 'too_fast';
  else if (rate <= bands.onTrackMax) pace = 'on_track';
  else if (rate <= bands.gaining) pace = 'too_slow';
  else pace = 'gaining';
  return { ...base, weeklyRatePct: rate, pace };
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

export function computeLeanoutStatus(input: {
  today: string;
  mode: TrainingModeStatus;
  weights: MeasureRow[];
  waists: MeasureRow[];
  bodyFats: MeasureRow[];
  liftSessions: LiftSession[];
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
    waistCm: computeMeasureTrend(input.waists),
    bodyFatPct: computeMeasureTrend(input.bodyFats),
    lifts,
    onTrack,
  };
}
