import { describe, it, expect } from 'vitest';
import {
  computeWeightPace,
  computeMeasureTrend,
  computeLiftRetention,
  computeLeanoutStatus,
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

  it('not enough data: too few weigh-ins, or the latest is over a week old', () => {
    expect(computeWeightPace([{ date: day(0), value: 100 }, { date: day(1), value: 100 }], TODAY).pace).toBe('not_enough_data');
    const old = weighIns(100, -0.7).filter(r => r.date <= day(10)); // nothing in the last 10 days
    expect(computeWeightPace(old, TODAY).pace).toBe('not_enough_data');
    expect(computeWeightPace([], TODAY)).toEqual({ latestKg: null, latestDate: null, weeklyRatePct: null, pace: 'not_enough_data' });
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
  const mode = { mode: 'leanout' as const, pending: null };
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
});
