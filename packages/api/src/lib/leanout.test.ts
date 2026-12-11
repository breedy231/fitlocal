import { describe, it, expect } from 'vitest';
import {
  computeWeightPace,
  computeMeasureTrend,
  computeLiftRetention,
  computeLeanoutStatus,
  estimateMaintenance,
  INTAKE_WINDOW_DAYS,
  KG_TO_LBS,
  type IntakeDay,
  type MeasureRow,
  type LiftSession,
} from 'fitlocal-shared';

const TODAY = '2026-12-20';

function day(offset: number): string {
  const d = new Date(`${TODAY}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

/** Daily weigh-ins for the last `days` days, losing `kgPerWeek`. Made-up numbers. */
function weighIns(start: number, kgPerWeek: number, days = 21): MeasureRow[] {
  return Array.from({ length: days }, (_, i) => ({ date: day(days - 1 - i), value: start + (kgPerWeek / 7) * i }));
}

/** Same, but start weight and weekly change are in lb (rows are stored in kg). */
function weighInsLb(startLb: number, lbPerWeek: number, days = 21): MeasureRow[] {
  return weighIns(startLb / KG_TO_LBS, lbPerWeek / KG_TO_LBS, days);
}

/**
 * Two weigh-ins in the recent window (`recentLb`) and two in the prior window
 * (`priorLb`), so the weekly change is exactly (recentLb - priorLb) / 2 lb.
 */
function twoWindows(recentLb: number, priorLb: number): MeasureRow[] {
  return [
    { date: day(0), value: recentLb / KG_TO_LBS }, { date: day(1), value: recentLb / KG_TO_LBS },
    { date: day(14), value: priorLb / KG_TO_LBS }, { date: day(15), value: priorLb / KG_TO_LBS },
  ];
}

describe('computeWeightPace', () => {
  it('on track at ~0.7%/week loss', () => {
    const w = computeWeightPace(weighIns(100, -0.7), TODAY);
    expect(w.pace).toBe('on_track');
    expect(w.weeklyRatePct).toBeCloseTo(-0.7, 1);
  });

  it('flags too fast, flat and gaining', () => {
    expect(computeWeightPace(weighIns(100, -1.6), TODAY).pace).toBe('too_fast');
    expect(computeWeightPace(weighIns(100, 0), TODAY).pace).toBe('too_slow');
    expect(computeWeightPace(weighIns(100, 0.5), TODAY).pace).toBe('gaining');
  });

  it("lean-out is the default goal: -0.45%/week is on track", () => {
    expect(computeWeightPace(weighIns(100, -0.45), TODAY).pace).toBe('on_track');
    expect(computeWeightPace(weighIns(100, -0.45), TODAY, 'leanout').pace).toBe('on_track');
    expect(computeWeightPace(weighIns(100, -0.45), TODAY, null).pace).toBe('on_track');
  });

  it('not enough data: too few weigh-ins, or the latest is over a week old', () => {
    expect(computeWeightPace([{ date: day(0), value: 100 }, { date: day(1), value: 100 }], TODAY).pace).toBe('not_enough_data');
    const old = weighIns(100, -0.7).filter(r => r.date <= day(10)); // nothing in the last 10 days
    expect(computeWeightPace(old, TODAY).pace).toBe('not_enough_data');
    expect(computeWeightPace([], TODAY)).toEqual({ latestKg: null, latestDate: null, weeklyRatePct: null, weeklyRateLb: null, pace: 'not_enough_data' });
  });
});

describe('computeWeightPace with goal cut (spec 30: bands in lb/week)', () => {
  // Same lb change a week gives the same pace at any body weight.
  describe.each([150, 220])('at %i lb', startLb => {
    const pace = (lbPerWeek: number) => computeWeightPace(weighInsLb(startLb, lbPerWeek), TODAY, 'cut').pace;

    it('too fast: losing more than 2 lb a week', () => {
      expect(pace(-3)).toBe('too_fast');
      expect(pace(-2.5)).toBe('too_fast');
    });
    it('on track: losing 0.75 to 2 lb a week', () => {
      expect(pace(-2)).toBe('on_track');
      expect(pace(-1.5)).toBe('on_track');
      expect(pace(-1)).toBe('on_track');
      expect(pace(-0.8)).toBe('on_track');
    });
    it('too slow: from losing under 0.75 lb up to gaining 0.5 lb', () => {
      expect(pace(-0.5)).toBe('too_slow');
      expect(pace(0)).toBe('too_slow');
      expect(pace(0.5)).toBe('too_slow');
    });
    it('gaining: more than 0.5 lb up a week', () => {
      expect(pace(0.6)).toBe('gaining');
      expect(pace(2)).toBe('gaining');
    });
  });

  it('band edges, judged on the rounded lb rate (0.1 lb steps)', () => {
    const paceOf = (recentLb: number, priorLb: number) => computeWeightPace(twoWindows(recentLb, priorLb), TODAY, 'cut');
    // prior 200 lb; weekly change = (recent - 200) / 2
    expect(paceOf(196, 200)).toMatchObject({ weeklyRateLb: -2, pace: 'on_track' }); // -2.0 lb: inclusive
    expect(paceOf(195.8, 200)).toMatchObject({ weeklyRateLb: -2.1, pace: 'too_fast' }); // -2.1 lb
    expect(paceOf(198.4, 200)).toMatchObject({ weeklyRateLb: -0.8, pace: 'on_track' }); // -0.8 lb
    expect(paceOf(198.6, 200)).toMatchObject({ weeklyRateLb: -0.7, pace: 'too_slow' }); // -0.7 lb
    expect(paceOf(201, 200)).toMatchObject({ weeklyRateLb: 0.5, pace: 'too_slow' }); // +0.5 lb: inclusive
    expect(paceOf(201.2, 200)).toMatchObject({ weeklyRateLb: 0.6, pace: 'gaining' }); // +0.6 lb
  });

  it('exact band edges: -0.75 is on track, -2.05 is too fast (halves round away from zero)', () => {
    const paceOf = (recentLb: number, priorLb: number) => computeWeightPace(twoWindows(recentLb, priorLb), TODAY, 'cut');
    expect(paceOf(198.5, 200)).toMatchObject({ weeklyRateLb: -0.8, pace: 'on_track' }); // -0.75
    expect(paceOf(195.9, 200)).toMatchObject({ weeklyRateLb: -2.1, pace: 'too_fast' }); // -2.05
    expect(paceOf(201, 200)).toMatchObject({ weeklyRateLb: 0.5, pace: 'too_slow' }); // +0.5
    // Same edges at another body weight.
    expect(paceOf(148.5, 150)).toMatchObject({ weeklyRateLb: -0.8, pace: 'on_track' });
    expect(paceOf(146, 150)).toMatchObject({ weeklyRateLb: -2, pace: 'on_track' });
    expect(paceOf(145.8, 150)).toMatchObject({ weeklyRateLb: -2.1, pace: 'too_fast' });
    expect(paceOf(221, 220)).toMatchObject({ weeklyRateLb: 0.5, pace: 'too_slow' });
    expect(paceOf(216, 220)).toMatchObject({ weeklyRateLb: -2, pace: 'on_track' });
    expect(paceOf(215.8, 220)).toMatchObject({ weeklyRateLb: -2.1, pace: 'too_fast' });
  });

  it('a rate that rounds onto an edge is judged at the edge', () => {
    // -2.04 lb a week rounds to -2.0: on track, not too fast.
    expect(computeWeightPace(twoWindows(195.92, 200), TODAY, 'cut')).toMatchObject({ weeklyRateLb: -2, pace: 'on_track' });
    // +0.54 lb a week rounds to +0.5: still too slow, not gaining.
    expect(computeWeightPace(twoWindows(201.08, 200), TODAY, 'cut')).toMatchObject({ weeklyRateLb: 0.5, pace: 'too_slow' });
  });

  it('-0.6 lb/week: on track for lean-out at 140 lb (-0.43%), too slow for a cut', () => {
    const rows = weighInsLb(140, -0.6);
    expect(computeWeightPace(rows, TODAY, 'leanout').pace).toBe('on_track');
    expect(computeWeightPace(rows, TODAY, 'cut').pace).toBe('too_slow');
  });

  it('keeps weeklyRatePct and adds weeklyRateLb', () => {
    const w = computeWeightPace(weighInsLb(200, -1.5), TODAY, 'cut');
    expect(w.weeklyRateLb).toBe(-1.5);
    expect(w.weeklyRatePct).toBeCloseTo(-0.75, 2);
  });

  it('not enough data stays not_enough_data', () => {
    expect(computeWeightPace([], TODAY, 'cut').pace).toBe('not_enough_data');
    expect(computeWeightPace([], TODAY, 'cut').weeklyRateLb).toBeNull();
  });
});

describe('weeklyRateLb on every goal', () => {
  it('is set for lean-out and no goal too, rounded to 0.1 lb', () => {
    const rows = weighInsLb(200, -1.26);
    expect(computeWeightPace(rows, TODAY, 'leanout').weeklyRateLb).toBe(-1.3);
    expect(computeWeightPace(rows, TODAY).weeklyRateLb).toBe(-1.3);
    expect(computeWeightPace(rows, TODAY, null).weeklyRateLb).toBe(-1.3);
  });

  it('never -0', () => {
    const w = computeWeightPace(weighInsLb(200, -0.01), TODAY, 'cut');
    expect(Object.is(w.weeklyRateLb, 0)).toBe(true);
    expect(Object.is(computeWeightPace(weighInsLb(200, 0), TODAY, 'leanout').weeklyRateLb, 0)).toBe(true);
  });

  it('null when the pace is not_enough_data (too few weigh-ins, or stale)', () => {
    expect(computeWeightPace([{ date: day(0), value: 90 }], TODAY, 'leanout').weeklyRateLb).toBeNull();
    const old = weighIns(100, -0.7).filter(r => r.date <= day(10));
    expect(computeWeightPace(old, TODAY, 'cut').weeklyRateLb).toBeNull();
  });
});

describe('computeMeasureTrend', () => {
  it('compares with the newest reading at least 3 weeks older', () => {
    const t = computeMeasureTrend([
      { date: day(35), value: 90 },
      { date: day(28), value: 89.5 },
      { date: day(14), value: 89 },
      { date: day(0), value: 88 },
    ]);
    expect(t).toEqual({ latest: 88, latestDate: day(0), change: -1.5, sinceDate: day(28) });
  });

  it('no change when there is no older reading', () => {
    expect(computeMeasureTrend([{ date: day(0), value: 88 }]).change).toBeNull();
  });
});

describe('computeLiftRetention', () => {
  const s = (id: number, name: string, ago: number, e1rmKg: number): LiftSession => ({ exerciseId: id, name, date: day(ago), e1rmKg });

  it('holding vs dropping, needs both windows', () => {
    const lifts = computeLiftRetention([
      s(1, 'Bench', 30, 100), s(1, 'Bench', 20, 102), s(1, 'Bench', 5, 101),
      s(2, 'Row', 25, 80), s(2, 'Row', 3, 74),
      s(3, 'Curl', 2, 30), // recent only: left out
    ], TODAY);
    expect(lifts.map(l => [l.name, l.status, l.changePct])).toEqual([
      ['Bench', 'holding', -1],
      ['Row', 'dropping', -7.5],
    ]);
  });

  it('ignores sessions outside the 6-week window', () => {
    expect(computeLiftRetention([s(1, 'Bench', 50, 100), s(1, 'Bench', 1, 100)], TODAY)).toEqual([]);
  });
});

describe('computeLeanoutStatus', () => {
  const mode = { mode: 'leanout' as const, goal: 'leanout' as const, pending: null };
  const lifts: LiftSession[] = [
    { exerciseId: 1, name: 'Bench', date: day(20), e1rmKg: 100 },
    { exerciseId: 1, name: 'Bench', date: day(3), e1rmKg: 100 },
  ];

  it('on track = weight on pace and every main lift holding', () => {
    const st = computeLeanoutStatus({ today: TODAY, mode, weights: weighIns(100, -0.7), waists: [], bodyFats: [], liftSessions: lifts });
    expect(st.onTrack).toBe(true);
  });

  it('off track when a lift drops, unknown without lift data', () => {
    const dropping = [...lifts, { exerciseId: 1, name: 'Bench', date: day(25), e1rmKg: 120 }];
    expect(computeLeanoutStatus({ today: TODAY, mode, weights: weighIns(100, -0.7), waists: [], bodyFats: [], liftSessions: dropping }).onTrack).toBe(false);
    expect(computeLeanoutStatus({ today: TODAY, mode, weights: weighIns(100, -0.7), waists: [], bodyFats: [], liftSessions: [] }).onTrack).toBeNull();
  });

  it('copies the goal from the mode and judges pace by it', () => {
    const cutMode = { mode: 'leanout' as const, goal: 'cut' as const, pending: null };
    // 140 lb losing 0.6 lb a week (-0.43%): lean-out on track, cut too slow.
    const input = { today: TODAY, waists: [], bodyFats: [], liftSessions: lifts, weights: weighInsLb(140, -0.6) };
    const asCut = computeLeanoutStatus({ ...input, mode: cutMode });
    expect(asCut.goal).toBe('cut');
    expect(asCut.weight.pace).toBe('too_slow');
    expect(asCut.onTrack).toBe(false);
    const asLeanout = computeLeanoutStatus({ ...input, mode });
    expect(asLeanout.goal).toBe('leanout');
    expect(asLeanout.weight.pace).toBe('on_track');
  });

  it('goal is null when no goal mode is set', () => {
    const none = { mode: 'normal' as const, goal: null, pending: null };
    expect(computeLeanoutStatus({ today: TODAY, mode: none, weights: [], waists: [], bodyFats: [], liftSessions: [] }).goal).toBeNull();
  });
});

// Spec 27. The window is the 28 days before TODAY (today excluded): offsets 1..28.
// First 7 days = offsets 22..28, last 7 = offsets 1..7; midpoints 25 and 4 -> 21 days apart.
describe('estimateMaintenance', () => {
  const LB = 1 / 2.2046226218;

  /**
   * One row per day in the window. `weightLb` maps a day offset to a weigh-in (lb);
   * the default weighs in every day at 200 lb (flat). Made-up numbers.
   */
  function window(opts: {
    kcal?: number | null | ((offset: number) => number | null);
    weightLb?: (offset: number) => number | null;
  } = {}): IntakeDay[] {
    const kcal = opts.kcal === undefined ? 2500 : opts.kcal;
    const weightLb = opts.weightLb ?? (() => 200);
    return Array.from({ length: INTAKE_WINDOW_DAYS }, (_, i) => {
      const offset = i + 1;
      const w = weightLb(offset);
      return {
        date: day(offset),
        calories: typeof kcal === 'function' ? kcal(offset) : kcal,
        bodyWeightKg: w == null ? null : w * LB,
      };
    });
  }

  it('28 days logged at 2,500 kcal, weight flat: maintenance 2,500, suggested 1,900', () => {
    const r = estimateMaintenance(window(), TODAY);
    expect(r).toMatchObject({
      windowDays: 28, loggedDays: 28, avgLoggedCalories: 2500, weightChangeLb: 0,
      estimatedMaintenance: 2500, suggestedTargetCalories: 1900, reason: null,
    });
  });

  it('weight up 2 lb between the window ends: about 2,170', () => {
    // 200 lb in the first 7 days (offsets 22-28), 202 lb in the last 7 (offsets 1-7).
    const r = estimateMaintenance(window({ weightLb: o => (o <= 7 ? 202 : o >= 22 ? 200 : null) }), TODAY);
    expect(r.weightChangeLb).toBeCloseTo(2, 5);
    expect(r.estimatedMaintenance).toBe(2170); // 2500 - 2 * 3500 / 21 = 2166.7 -> 2170
    expect(r.suggestedTargetCalories).toBe(1700); // 2170 - 600 = 1570 -> 1550 -> clamped to 1700
  });

  it('28 days at 2,000 kcal, weight down 3 lb: about 2,500', () => {
    const r = estimateMaintenance(window({ kcal: 2000, weightLb: o => (o <= 7 ? 197 : o >= 22 ? 200 : null) }), TODAY);
    expect(r.estimatedMaintenance).toBe(2500);
    expect(r.suggestedTargetCalories).toBe(1900);
  });

  it('only 15 logged days: nulls, not_enough_logged_days', () => {
    const r = estimateMaintenance(window({ kcal: o => (o <= 15 ? 2500 : null) }), TODAY);
    expect(r).toMatchObject({
      loggedDays: 15, avgLoggedCalories: 2500, estimatedMaintenance: null,
      suggestedTargetCalories: null, reason: 'not_enough_logged_days',
    });
  });

  it('21 logged days is enough, 20 is not', () => {
    expect(estimateMaintenance(window({ kcal: o => (o <= 21 ? 2500 : null) }), TODAY).reason).toBeNull();
    expect(estimateMaintenance(window({ kcal: o => (o <= 20 ? 2500 : null) }), TODAY).reason).toBe('not_enough_logged_days');
  });

  it('one weigh-in in the first 7 days: nulls, not_enough_weigh_ins', () => {
    const r = estimateMaintenance(window({ weightLb: o => (o === 25 || o <= 7 ? 200 : null) }), TODAY);
    expect(r).toMatchObject({
      estimatedMaintenance: null, suggestedTargetCalories: null, weightChangeLb: null, reason: 'not_enough_weigh_ins',
    });
    // Same for the last 7 days.
    const r2 = estimateMaintenance(window({ weightLb: o => (o === 3 || o >= 22 ? 200 : null) }), TODAY);
    expect(r2.reason).toBe('not_enough_weigh_ins');
  });

  it('two weigh-ins at each end is enough', () => {
    const r = estimateMaintenance(window({ weightLb: o => ([1, 2, 27, 28].includes(o) ? 200 : null) }), TODAY);
    expect(r.reason).toBeNull();
    expect(r.estimatedMaintenance).toBe(2500);
  });

  it('days under 1,200 kcal are not logged and not in the average', () => {
    const r = estimateMaintenance(window({ kcal: o => (o <= 4 ? 800 : o === 5 ? 1200 : 2000) }), TODAY);
    expect(r.loggedDays).toBe(24); // 28 - 4 low days (1,200 itself counts)
    expect(r.avgLoggedCalories).toBe(Math.round((23 * 2000 + 1200) / 24));
  });

  it('logged-days check wins when both rules fail', () => {
    const r = estimateMaintenance(window({ kcal: null, weightLb: () => null }), TODAY);
    expect(r.reason).toBe('not_enough_logged_days');
    expect(r.avgLoggedCalories).toBeNull();
  });

  it('suggested target below 1,700 is clamped to 1,700; otherwise rounded to 50', () => {
    expect(estimateMaintenance(window({ kcal: 2200 }), TODAY).suggestedTargetCalories).toBe(1700); // 1600 -> 1700
    expect(estimateMaintenance(window({ kcal: 2830 }), TODAY).suggestedTargetCalories).toBe(2250); // 2230 -> 2250
  });

  it('today and days before the window are ignored', () => {
    const rows: IntakeDay[] = [
      ...window(),
      { date: TODAY, calories: 100000, bodyWeightKg: 500 },
      { date: day(29), calories: 100000, bodyWeightKg: 500 },
    ];
    const r = estimateMaintenance(rows, TODAY);
    expect(r.loggedDays).toBe(28);
    expect(r.estimatedMaintenance).toBe(2500);
  });

  it('no rows at all', () => {
    expect(estimateMaintenance([], TODAY)).toEqual({
      windowDays: 28, loggedDays: 0, avgLoggedCalories: null, weightChangeLb: null,
      estimatedMaintenance: null, suggestedTargetCalories: null, reason: 'not_enough_logged_days',
    });
  });
});

describe('computeLeanoutStatus runsThisWeek', () => {
  const base = { today: TODAY, weights: [], waists: [], bodyFats: [], liftSessions: [] };
  it('passes the caller\'s count through, null when omitted', () => {
    const mode = { mode: 'leanout' as const, goal: 'cut' as const, pending: null };
    expect(computeLeanoutStatus({ ...base, mode, runsThisWeek: 2 }).runsThisWeek).toBe(2);
    expect(computeLeanoutStatus({ ...base, mode }).runsThisWeek).toBeNull();
  });
});
