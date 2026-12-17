// What the progression suggestion does with a negative weight_kg, the way an
// assisted lift is logged (Brendan, 2026-12-13; rule 3, 2026-12-15): progress
// means less assistance, a deload or a return from layoff means more assistance.
//
// Assisted history is -18, -14, -9 kg over three sessions (less assistance each
// time), 3 working sets per session. The newest session is the one on daysAgo 1.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { deloadWeightKg } from 'fitlocal-shared';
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

  it('a deload after missing the rep range adds assistance back (more negative)', () => {
    const exId = ctx.seedExercise(NAME);
    ctx.seedSessions(exId, history(5));
    const r = computeProgression(exId, NAME, ctx.db);
    expect(r.directive).toBe('deload');
    expect(r.weightKg).toBe(deloadWeightKg(-9));
    expect(r.weightKg).toBeCloseTo(-10.2058, 3);
    expect(r.weightKg).toBeLessThan(-9);
  });

  it('the batch deload matches', () => {
    const exId = ctx.seedExercise(NAME);
    ctx.seedSessions(exId, history(5));
    const r = computeProgressionBatch([{ id: exId, name: NAME }], ctx.db).get(exId)!;
    expect(r.directive).toBe('deload');
    expect(r.weightKg).toBe(deloadWeightKg(-9));
  });

  describe('return from layoff', () => {
    // Fixed clock: 13:00 Chicago, so UTC and Chicago dates agree.
    const NOW = new Date('2026-06-15T18:00:00Z');
    const dateAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString().slice(0, 10);
    function seedAt(exId: number, days: number) {
      const wId = ctx.seedWorkout(dateAgo(days));
      const weId = ctx.seedWorkoutExercise(wId, exId);
      for (let i = 0; i < 3; i++) ctx.seedSet(weId, 8, -9);
    }

    it('50 days stale adds assistance back (x0.8 factor), from both functions', () => {
      const exId = ctx.seedExercise(NAME);
      seedAt(exId, 50);
      const single = computeProgression(exId, NAME, ctx.db, NOW);
      const batch = computeProgressionBatch([{ id: exId, name: NAME }], ctx.db, NOW).get(exId)!;
      for (const r of [single, batch]) {
        expect(r.directive).toBe('deload');
        expect(r.layoffDays).toBe(50);
        expect(r.weightKg).toBe(deloadWeightKg(-9, 0.8));
        expect(r.weightKg).toBeCloseTo(-11.34, 2);
      }
    });

    it('20 days stale has no layoff fields and holds -9', () => {
      const exId = ctx.seedExercise(NAME);
      seedAt(exId, 20);
      const single = computeProgression(exId, NAME, ctx.db, NOW);
      const batch = computeProgressionBatch([{ id: exId, name: NAME }], ctx.db, NOW).get(exId)!;
      for (const r of [single, batch]) {
        expect(r.layoffDays).toBeUndefined();
        expect(r).toMatchObject({ directive: 'hold', weightKg: -9 });
      }
    });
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

  it('after topping the range it adds reps and keeps the assistance (-9 kg)', () => {
    const exId = ctx.seedExercise(NAME);
    ctx.seedSessions(exId, history(15));
    const r = computeProgression(exId, NAME, ctx.db);
    expect(r).toMatchObject({ directive: 'up', weightKg: -9, reps: 16 });
  });

  it('the batch version keeps the assistance too', () => {
    const exId = ctx.seedExercise(NAME);
    ctx.seedSessions(exId, history(15));
    const r = computeProgressionBatch([{ id: exId, name: NAME }], ctx.db).get(exId)!;
    expect(r).toMatchObject({ directive: 'up', weightKg: -9, reps: 16 });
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
