// What the progression suggestion does with a negative weight_kg, the way an
// assisted lift is logged (Brendan, 2026-12-13). Pins today's results and
// changes no behaviour. Tests named "(surprising)" pin a result that looks
// wrong for an assisted lift; each has a line in NIGHT_TODOS.md.
//
// Assisted history is -18, -14, -9 kg over three sessions (less assistance each
// time), 3 working sets per session. The newest session is the one on daysAgo 1.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { computeProgression, computeProgressionBatch, recentWeightIncreaseIds } from './progression.js';
import { createTestDb } from './test-helpers.js';
import { localDate } from './dates.js';

let ctx: ReturnType<typeof createTestDb>;
beforeEach(() => { ctx = createTestDb(); });
afterEach(() => { ctx.cleanup(); });

const sets = (reps: number, kg: number) => Array.from({ length: 3 }, () => ({ reps, weightKg: kg }));
/** Oldest to newest: -18, -14, -9 kg. */
const history = (reps: number) => [
  { daysAgo: 15, sets: sets(reps, -18) },
  { daysAgo: 8, sets: sets(reps, -14) },
  { daysAgo: 1, sets: sets(reps, -9) },
];

describe('negative set weight: progression suggestion (accessory-class assisted machine)', () => {
  const NAME = 'Assisted Lat Pulldown'; // accessory: 8-12 reps, 1 kg jump

  it('holds the latest weight (-9 kg) when the reps are mid-range', () => {
    const exId = ctx.seedExercise(NAME);
    ctx.seedSessions(exId, history(8));
    const r = computeProgression(exId, NAME, ctx.db);
    expect(r).toMatchObject({ directive: 'hold', weightKg: -9, reps: 8, sets: 3, classification: 'accessory' });
  });

  it('suggests less assistance (-7.94 kg) after topping the rep range in 2+ sessions', () => {
    const exId = ctx.seedExercise(NAME);
    ctx.seedSessions(exId, history(12));
    const r = computeProgression(exId, NAME, ctx.db);
    expect(r.directive).toBe('up');
    // -9 kg + the 1 kg jump = -8 kg = -17.64 lb, put on the 2.5 lb grid: -17.5 lb.
    expect(r.weightKg).toBeCloseTo(-7.9379, 3);
    expect(r.heldWeightKg).toBe(-9);
  });

  it('a deload after missing the rep range drops the weight to 0, which is no assistance at all (surprising)', () => {
    const exId = ctx.seedExercise(NAME);
    ctx.seedSessions(exId, history(5));
    const r = computeProgression(exId, NAME, ctx.db);
    // A lighter, easier session for an assisted lift would mean MORE assistance (below -9 kg).
    expect(r.directive).toBe('deload');
    expect(r.weightKg).toBe(0);
  });

  it('no return-from-layoff drop applies to a negative weight (surprising)', () => {
    // Pins that no layoff drop applies to a negative weight: layoffResult() only acts
    // when lastWeight > 0. A positive weight 50 days stale would lose 20%.
    const exId = ctx.seedExercise(NAME);
    ctx.seedSessions(exId, [{ daysAgo: 50, sets: sets(8, -9) }]);
    const r = computeProgression(exId, NAME, ctx.db);
    expect(r.layoffDays).toBeUndefined();
    expect(r).toMatchObject({ directive: 'hold', weightKg: -9 });
  });

  it('the batch version gives the same suggestions', () => {
    const a = ctx.seedExercise(NAME);
    const b = ctx.seedExercise('Assisted Dip Machine Row');
    ctx.seedSessions(a, history(12));
    ctx.seedSessions(b, history(8));
    const batch = computeProgressionBatch([{ id: a, name: NAME }, { id: b, name: 'Assisted Dip Machine Row' }], ctx.db);
    expect(batch.get(a)).toMatchObject({ directive: 'up' });
    expect(batch.get(a)!.weightKg).toBeCloseTo(-7.9379, 3);
    expect(batch.get(b)).toMatchObject({ directive: 'hold', weightKg: -9 });
  });
});

describe('negative set weight: progression suggestion (bodyweight-class assisted pull-up)', () => {
  const NAME = 'Assisted Pull-Up'; // bodyweight: 8-15 reps, no weight jump

  it('holds -9 kg while the reps are below the top of the range', () => {
    const exId = ctx.seedExercise(NAME);
    ctx.seedSessions(exId, history(8));
    expect(computeProgression(exId, NAME, ctx.db)).toMatchObject({ directive: 'hold', weightKg: -9, classification: 'bodyweight' });
  });

  it('after topping the range it adds reps and resets the weight to 0, dropping the assistance entirely (surprising)', () => {
    const exId = ctx.seedExercise(NAME);
    ctx.seedSessions(exId, history(15));
    const r = computeProgression(exId, NAME, ctx.db);
    expect(r).toMatchObject({ directive: 'up', weightKg: 0, reps: 16 });
  });
});

describe('negative set weight: recent weight increases (lean-out one-increase-per-week rule)', () => {
  it('less assistance counts as a weight increase (-18, -14, -9)', () => {
    const exId = ctx.seedExercise('Assisted Lat Pulldown');
    ctx.seedSessions(exId, history(8));
    expect(recentWeightIncreaseIds([exId], ctx.db, localDate(), 30).has(exId)).toBe(true);
  });

  it('more assistance is not a weight increase: -9 then -14', () => {
    const exId = ctx.seedExercise('Assisted Lat Pulldown');
    ctx.seedSessions(exId, [
      { daysAgo: 8, sets: sets(8, -9) },
      { daysAgo: 1, sets: sets(8, -14) },
    ]);
    expect(recentWeightIncreaseIds([exId], ctx.db, localDate(), 30).size).toBe(0);
  });
});
