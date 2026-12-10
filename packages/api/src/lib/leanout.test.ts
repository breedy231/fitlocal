import { describe, it, expect } from 'vitest';
import {
  computeWeightPace,
  computeMeasureTrend,
  computeLiftRetention,
  computeLeanoutStatus,
  estimateMaintenance,
  INTAKE_WINDOW_DAYS,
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
    expect(computeWeightPace([], TODAY)).toEqual({ latestKg: null, latestDate: null, weeklyRatePct: null, pace: 'not_enough_data' });
  });
});

describe('computeWeightPace with goal cut (spec 26)', () => {
  it('uses cut bands: too fast, on track, too slow, gaining', () => {
    expect(computeWeightPace(weighIns(100, -1.5), TODAY, 'cut').pace).toBe('too_fast');
    expect(computeWeightPace(weighIns(100, -0.8), TODAY, 'cut').pace).toBe('on_track');
    expect(computeWeightPace(weighIns(100, -0.3), TODAY, 'cut').pace).toBe('too_slow');
    expect(computeWeightPace(weighIns(100, 0.5), TODAY, 'cut').pace).toBe('gaining');
  });

  it('-0.45%/week: on track for lean-out, too slow for a cut', () => {
    const rows = weighIns(100, -0.45);
    expect(computeWeightPace(rows, TODAY, 'leanout').pace).toBe('on_track');
    expect(computeWeightPace(rows, TODAY, 'cut').pace).toBe('too_slow');
  });

  it('band edges: -1.25 and -0.5 are inclusive of on track, +0.25 of too slow', () => {
    // Two weigh-ins in the recent window (value v) and two in the prior window
    // (100), so the weekly rate is exactly (v - 100) / 2 percent.
    const edge = (v: number): MeasureRow[] => [
      { date: day(0), value: v }, { date: day(1), value: v },
      { date: day(14), value: 100 }, { date: day(15), value: 100 },
    ];
    expect(computeWeightPace(edge(97.5), TODAY, 'cut').pace).toBe('on_track'); // -1.25
    expect(computeWeightPace(edge(97.4), TODAY, 'cut').pace).toBe('too_fast'); // -1.3
    expect(computeWeightPace(edge(99), TODAY, 'cut').pace).toBe('on_track'); // -0.5
    expect(computeWeightPace(edge(99.2), TODAY, 'cut').pace).toBe('too_slow'); // -0.4
    expect(computeWeightPace(edge(100.5), TODAY, 'cut').pace).toBe('too_slow'); // +0.25
    expect(computeWeightPace(edge(100.6), TODAY, 'cut').pace).toBe('gaining'); // +0.3
  });

  it('not enough data stays not_enough_data', () => {
    expect(computeWeightPace([], TODAY, 'cut').pace).toBe('not_enough_data');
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
    const input = { today: TODAY, waists: [], bodyFats: [], liftSessions: lifts, weights: weighIns(100, -0.45) };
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
