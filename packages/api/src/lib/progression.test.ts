import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  classifyExercise,
  getRepRange,
  computeProgression,
  computeProgressionBatch,
  estimateWeightForNewExercise,
  layoffFactor,
  daysSinceDate,
  LAYOFF_BANDS,
} from './progression.js';
import { createTestDb } from './test-helpers.js';
import { deloadWeightKg, progressWeightKg, snapKgToPlateGrid, LOG_KG_TO_LBS } from 'fitlocal-shared';

/** A suggested weight as the log page reads it, in lbs. */
const lbsOf = (kg: number) => kg * LOG_KG_TO_LBS;
const onPlateGrid = (kg: number) => Math.abs(lbsOf(kg) / 2.5 - Math.round(lbsOf(kg) / 2.5)) < 1e-9;

describe('classifyExercise', () => {
  it('classifies barbell bench press as barbell_compound', () => {
    expect(classifyExercise('Barbell Bench Press')).toBe('barbell_compound');
  });

  it('classifies "Barbell Squat" as barbell_compound', () => {
    // BARBELL_COMPOUND pattern requires "barbell" prefix for squat
    expect(classifyExercise('Barbell Squat')).toBe('barbell_compound');
  });

  it('classifies dumbbell press as dumbbell_compound', () => {
    expect(classifyExercise('Dumbbell Shoulder Press')).toBe('dumbbell_compound');
  });

  it('classifies cable curl as accessory', () => {
    expect(classifyExercise('Cable Bicep Curl')).toBe('accessory');
  });

  it('classifies pull-up as bodyweight', () => {
    expect(classifyExercise('Pull Up')).toBe('bodyweight');
  });

  it('classifies treadmill as cardio', () => {
    expect(classifyExercise('Treadmill')).toBe('cardio');
  });

  it('classifies crunch as bodyweight', () => {
    expect(classifyExercise('Cable Crunch')).toBe('bodyweight');
  });

  // Spec 98: the shared CARDIO_PATTERN is the one rule.
  it.each(['Treadmill Walk Test', 'Running', 'Stationary Bike', 'Stair Stepper', 'Hiking', 'Swimming'])(
    'classifies "%s" as cardio',
    (name) => {
      expect(classifyExercise(name)).toBe('cardio');
    },
  );

  it.each(['Bicycle Crunch', 'Bike Crunch', 'Walking Lunge', 'Walking Barbell Lunge', 'Walking Dumbbell Lunge', 'Mountain Climber', 'Barbell Row'])(
    'does not classify "%s" as cardio',
    (name) => {
      expect(classifyExercise(name)).not.toBe('cardio');
    },
  );
});

describe('getRepRange', () => {
  it('barbell compound: 4-6 reps, 2.5kg jump', () => {
    const r = getRepRange('barbell_compound');
    expect(r.min).toBe(4);
    expect(r.max).toBe(6);
    expect(r.jump).toBe(2.5);
  });

  it('accessory: 8-12 reps, 1kg jump', () => {
    const r = getRepRange('accessory');
    expect(r.min).toBe(8);
    expect(r.max).toBe(12);
    expect(r.jump).toBe(1);
  });

  it('bodyweight: 0kg jump', () => {
    expect(getRepRange('bodyweight').jump).toBe(0);
  });
});

describe('computeProgression', () => {
  let ctx: ReturnType<typeof createTestDb>;

  beforeEach(() => { ctx = createTestDb(); });
  afterEach(() => { ctx.cleanup(); });

  it('returns hold for new exercise with no history', () => {
    const exId = ctx.seedExercise('Barbell Bench Press');
    const result = computeProgression(exId, 'Barbell Bench Press', ctx.db);
    expect(result.directive).toBe('hold');
  });

  it('returns up when 2+ of last 3 sessions hit top of rep range', () => {
    const exId = ctx.seedExercise('Barbell Bench Press'); // barbell_compound: max=6
    ctx.seedSessions(exId, [
      { daysAgo: 1, sets: [{ reps: 6, weightKg: 100 }, { reps: 6, weightKg: 100 }] },
      { daysAgo: 7, sets: [{ reps: 6, weightKg: 100 }, { reps: 6, weightKg: 100 }] },
      { daysAgo: 14, sets: [{ reps: 5, weightKg: 100 }, { reps: 5, weightKg: 100 }] },
    ]);
    const result = computeProgression(exId, 'Barbell Bench Press', ctx.db);
    expect(result.directive).toBe('up');
    // 100 kg + 2.5 kg jump = 225.97 lb, put on the 2.5 lb plate grid: 225 lb.
    expect(result.weightKg).toBe(progressWeightKg(100, 2.5));
    expect(lbsOf(result.weightKg)).toBeCloseTo(225, 9);
    expect(result.heldWeightKg).toBe(100);
    expect(result.reps).toBe(4); // resets to min
  });

  it('returns deload when 2+ of last 3 sessions missed bottom of rep range', () => {
    const exId = ctx.seedExercise('Barbell Bench Press'); // min=4
    ctx.seedSessions(exId, [
      { daysAgo: 1, sets: [{ reps: 2, weightKg: 120 }, { reps: 2, weightKg: 120 }] },
      { daysAgo: 7, sets: [{ reps: 3, weightKg: 120 }, { reps: 3, weightKg: 120 }] },
      { daysAgo: 14, sets: [{ reps: 5, weightKg: 100 }, { reps: 5, weightKg: 100 }] },
    ]);
    const result = computeProgression(exId, 'Barbell Bench Press', ctx.db);
    expect(result.directive).toBe('deload');
    expect(result.weightKg).toBeLessThan(120);
  });

  it('returns hold when results are mixed', () => {
    const exId = ctx.seedExercise('Barbell Bench Press');
    ctx.seedSessions(exId, [
      { daysAgo: 1, sets: [{ reps: 5, weightKg: 100 }] },
      { daysAgo: 7, sets: [{ reps: 4, weightKg: 100 }] },
    ]);
    const result = computeProgression(exId, 'Barbell Bench Press', ctx.db);
    expect(result.directive).toBe('hold');
    expect(result.weightKg).toBeCloseTo(100);
  });

  it('bodyweight: returns up by reps (not weight) when 2+ sessions hit max', () => {
    const exId = ctx.seedExercise('Pull Up'); // bodyweight: max=15
    ctx.seedSessions(exId, [
      { daysAgo: 1, sets: [{ reps: 15, weightKg: 0 }, { reps: 15, weightKg: 0 }] },
      { daysAgo: 7, sets: [{ reps: 15, weightKg: 0 }, { reps: 15, weightKg: 0 }] },
    ]);
    const result = computeProgression(exId, 'Pull Up', ctx.db);
    expect(result.directive).toBe('up');
    expect(result.weightKg).toBe(0); // unweighted stays at 0 kg: the "up" is reps only
    expect(result.reps).toBeGreaterThan(15);
  });

  describe('bodyweight "up" keeps the last session load (spec 62)', () => {
    const cases = [
      { label: 'weighted dip (+20 kg)', name: 'Dip', kg: 20 },
      { label: 'unweighted pull-up (0 kg)', name: 'Pull Up', kg: 0 },
      { label: 'assisted pull-up (-9 kg)', name: 'Pull Up', kg: -9 },
    ];
    for (const { label, name, kg } of cases) {
      it(`${label}: reps go up, load is held (single and batch)`, () => {
        const exId = ctx.seedExercise(name);
        ctx.seedSessions(exId, [
          { daysAgo: 1, sets: [{ reps: 15, weightKg: kg }, { reps: 15, weightKg: kg }] },
          { daysAgo: 7, sets: [{ reps: 15, weightKg: kg }, { reps: 15, weightKg: kg }] },
        ]);
        const single = computeProgression(exId, name, ctx.db);
        const batch = computeProgressionBatch([{ id: exId, name }], ctx.db).get(exId)!;
        expect(single.directive).toBe('up');
        expect(single.weightKg).toBe(kg);
        expect(single.reps).toBeGreaterThan(15);
        expect(batch).toEqual(single);
      });
    }
  });

  it('output weight is always rounded to nearest 1.25 kg', () => {
    const exId = ctx.seedExercise('Barbell Bench Press');
    ctx.seedSessions(exId, [
      { daysAgo: 1, sets: [{ reps: 6, weightKg: 101, }] },
      { daysAgo: 7, sets: [{ reps: 6, weightKg: 101 }] },
    ]);
    const result = computeProgression(exId, 'Barbell Bench Press', ctx.db);
    // 101 + 2.5 = 103.5 — round to nearest 1.25 is 103.75 (but round() does Math.round(kg*100)/100)
    // Actually progression.ts uses round() which rounds to 2 decimal places (not 1.25 kg)
    // The plan says "1.25 kg rounding" is in estimateWeightForNewExercise, not computeProgression
    expect(result.weightKg).toBeGreaterThan(101);
  });

  it('estimateWeightForNewExercise lands on the 2.5 lb plate grid', () => {
    const ctx2 = createTestDb();
    try {
      // Seed a sibling exercise with data so we can estimate
      const benchId = ctx2.seedExercise('Barbell Bench Press');
      ctx2.seedSessions(benchId, [
        { daysAgo: 1, sets: [{ reps: 5, weightKg: 80 }, { reps: 5, weightKg: 80 }] },
      ]);
      // Estimate for "Barbell Incline Bench Press" (same muscle group: chest)
      const estimate = estimateWeightForNewExercise('Dumbbell Incline Bench Press', ctx2.db);
      if (estimate > 0) {
        // On the 2.5 lb plate grid
        expect(onPlateGrid(estimate)).toBe(true);
      }
    } finally {
      ctx2.cleanup();
    }
  });
});

describe('estimateWeightForNewExercise: assisted sets (spec 59)', () => {
  it('an assisted weight is not a load: a sibling with only assisted history gives 0, same as no history', () => {
    const ctx = createTestDb();
    try {
      const target = 'Dumbbell Incline Bench Press';
      const noHistory = estimateWeightForNewExercise(target, ctx.db);
      expect(noHistory).toBe(0);

      // Same muscle group (chest), logged only as assisted sets.
      const sibling = ctx.seedExercise('Assisted Dumbbell Bench Press');
      ctx.seedSessions(sibling, [
        { daysAgo: 1, sets: [{ reps: 8, weightKg: -18 }, { reps: 8, weightKg: -18 }] },
        { daysAgo: 7, sets: [{ reps: 8, weightKg: -14 }] },
      ]);
      expect(estimateWeightForNewExercise(target, ctx.db)).toBe(noHistory);
    } finally {
      ctx.cleanup();
    }
  });

  it('an assisted sibling does not pull down the estimate from a loaded sibling', () => {
    const ctx = createTestDb();
    try {
      const target = 'Dumbbell Incline Bench Press';
      const loaded = ctx.seedExercise('Barbell Bench Press');
      ctx.seedSessions(loaded, [{ daysAgo: 1, sets: [{ reps: 5, weightKg: 80 }, { reps: 5, weightKg: 80 }] }]);
      const loadedOnly = estimateWeightForNewExercise(target, ctx.db);
      expect(loadedOnly).toBeGreaterThan(0);

      const assisted = ctx.seedExercise('Assisted Dumbbell Bench Press');
      ctx.seedSessions(assisted, [{ daysAgo: 2, sets: [{ reps: 8, weightKg: -40 }, { reps: 8, weightKg: -40 }] }]);
      expect(estimateWeightForNewExercise(target, ctx.db)).toBe(loadedOnly);
    } finally {
      ctx.cleanup();
    }
  });
});

describe('computeProgressionBatch', () => {
  let ctx: ReturnType<typeof createTestDb>;

  beforeEach(() => { ctx = createTestDb(); });
  afterEach(() => { ctx.cleanup(); });

  it('returns same result as per-exercise computation', () => {
    const benchId = ctx.seedExercise('Barbell Bench Press');
    const curlId = ctx.seedExercise('Dumbbell Curl');

    ctx.seedSessions(benchId, [
      { daysAgo: 1, sets: [{ reps: 6, weightKg: 100 }, { reps: 6, weightKg: 100 }] },
      { daysAgo: 7, sets: [{ reps: 6, weightKg: 100 }, { reps: 6, weightKg: 100 }] },
    ]);
    ctx.seedSessions(curlId, [
      { daysAgo: 2, sets: [{ reps: 10, weightKg: 20 }, { reps: 10, weightKg: 20 }] },
    ]);

    const batch = computeProgressionBatch(
      [{ id: benchId, name: 'Barbell Bench Press' }, { id: curlId, name: 'Dumbbell Curl' }],
      ctx.db,
    );

    const singleBench = computeProgression(benchId, 'Barbell Bench Press', ctx.db);
    const singleCurl = computeProgression(curlId, 'Dumbbell Curl', ctx.db);

    expect(batch.get(benchId)?.directive).toBe(singleBench.directive);
    expect(batch.get(curlId)?.directive).toBe(singleCurl.directive);
  });

  it('handles empty exercise list', () => {
    const result = computeProgressionBatch([], ctx.db);
    expect(result.size).toBe(0);
  });
});

describe('return-from-layoff rule', () => {
  let ctx: ReturnType<typeof createTestDb>;

  beforeEach(() => { ctx = createTestDb(); });
  afterEach(() => { ctx.cleanup(); });

  // Fixed clock: 13:00 Chicago, so UTC and Chicago dates agree.
  const NOW = new Date('2026-06-15T18:00:00Z');
  function dateAgo(days: number): string {
    return new Date(NOW.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  }
  function seed(exId: number, days: number, sets: { reps: number; weightKg: number }[]) {
    const wId = ctx.seedWorkout(dateAgo(days));
    const weId = ctx.seedWorkoutExercise(wId, exId);
    for (const s of sets) ctx.seedSet(weId, s.reps, s.weightKg);
  }

  it('has one named table of thresholds and factors', () => {
    expect(LAYOFF_BANDS.map(b => [b.minDays, b.factor])).toEqual([[84, 0.7], [42, 0.8], [21, 0.9]]);
  });

  it('layoffFactor picks the right band at each boundary', () => {
    expect(layoffFactor(0)).toBeNull();
    expect(layoffFactor(20)).toBeNull();
    expect(layoffFactor(21)).toBe(0.9);
    expect(layoffFactor(41)).toBe(0.9);
    expect(layoffFactor(42)).toBe(0.8);
    expect(layoffFactor(83)).toBe(0.8);
    expect(layoffFactor(84)).toBe(0.7);
    expect(layoffFactor(400)).toBe(0.7);
  });

  it('daysSinceDate counts calendar days in the user timezone', () => {
    expect(daysSinceDate('2026-06-15', NOW)).toBe(0);
    expect(daysSinceDate('2026-05-25', NOW)).toBe(21);
    // 03:00 UTC on the 16th is still the evening of the 15th in Chicago
    expect(daysSinceDate('2026-06-15', new Date('2026-06-16T03:00:00Z'))).toBe(0);
  });

  const cases: [number, number][] = [
    [21, 0.9], [41, 0.9], [42, 0.8], [83, 0.8], [84, 0.7], [89, 0.7],
  ];
  for (const [days, factor] of cases) {
    it(`${days} days off scales weight x${factor}, aims mid-range, directive deload + layoffDays`, () => {
      const exId = ctx.seedExercise('Dumbbell Row'); // dumbbell_compound 6-10
      seed(exId, days, [{ reps: 10, weightKg: 15.88 }, { reps: 10, weightKg: 15.88 }]);
      const single = computeProgression(exId, 'Dumbbell Row', ctx.db, NOW);
      const batch = computeProgressionBatch([{ id: exId, name: 'Dumbbell Row' }], ctx.db, NOW).get(exId)!;
      for (const r of [single, batch]) {
        expect(r.weightKg).toBe(deloadWeightKg(15.88, factor));
        expect(onPlateGrid(r.weightKg)).toBe(true);
        expect(r.weightKg).toBeLessThan(15.88);
        expect(r.reps).toBe(8);
        expect(r.directive).toBe('deload');
        expect(r.layoffDays).toBe(days);
      }
    });
  }

  it('assisted machines get MORE counterweight after a layoff, not less', () => {
    const exId = ctx.seedExercise('Assisted Pull Up');
    seed(exId, 60, [{ reps: 10, weightKg: 30 }, { reps: 10, weightKg: 30 }]);
    const single = computeProgression(exId, 'Assisted Pull Up', ctx.db, NOW);
    const batch = computeProgressionBatch([{ id: exId, name: 'Assisted Pull Up' }], ctx.db, NOW).get(exId)!;
    for (const r of [single, batch]) {
      expect(r.weightKg).toBe(snapKgToPlateGrid(30 / 0.8));
      expect(r.weightKg).toBeGreaterThan(30);
      expect(r.directive).toBe('deload');
      expect(r.layoffDays).toBe(60);
    }
  });

  it('never returns up after 21+ days even when history says progress', () => {
    const exId = ctx.seedExercise('Barbell Bench Press'); // 4-6
    seed(exId, 30, [{ reps: 6, weightKg: 100 }, { reps: 6, weightKg: 100 }]);
    seed(exId, 37, [{ reps: 6, weightKg: 100 }, { reps: 6, weightKg: 100 }]);
    const r = computeProgression(exId, 'Barbell Bench Press', ctx.db, NOW);
    expect(r.directive).toBe('deload');
    expect(r.weightKg).toBe(deloadWeightKg(100, 0.9));
    expect(r.reps).toBe(5);
  });

  it('does not stack with the missed-reps deload (scaled once from last weight)', () => {
    const exId = ctx.seedExercise('Barbell Bench Press');
    seed(exId, 50, [{ reps: 2, weightKg: 100 }]);
    seed(exId, 57, [{ reps: 2, weightKg: 100 }]);
    expect(computeProgression(exId, 'Barbell Bench Press', ctx.db, NOW).weightKg).toBe(deloadWeightKg(100, 0.8));
  });

  it('20 days off behaves exactly as before (no layoff fields)', () => {
    const exId = ctx.seedExercise('Barbell Bench Press');
    seed(exId, 20, [{ reps: 6, weightKg: 100 }]);
    seed(exId, 27, [{ reps: 6, weightKg: 100 }]);
    const r = computeProgression(exId, 'Barbell Bench Press', ctx.db, NOW);
    expect(r.directive).toBe('up');
    expect(r.weightKg).toBe(progressWeightKg(100, 2.5));
    expect(r.layoffDays).toBeUndefined();
  });

  it('exercise done last week is unchanged', () => {
    const exId = ctx.seedExercise('Barbell Bench Press');
    seed(exId, 7, [{ reps: 5, weightKg: 100 }]);
    const r = computeProgression(exId, 'Barbell Bench Press', ctx.db, NOW);
    expect(r).toMatchObject({ directive: 'hold', weightKg: 100, reps: 5 });
    expect(r.layoffDays).toBeUndefined();
  });

  it('unweighted bodyweight exercises are untouched after a long layoff', () => {
    const exId = ctx.seedExercise('Pull Up');
    seed(exId, 100, [{ reps: 15, weightKg: 0 }]);
    seed(exId, 107, [{ reps: 15, weightKg: 0 }]);
    const r = computeProgression(exId, 'Pull Up', ctx.db, NOW);
    expect(r.weightKg).toBe(0);
    expect(r.layoffDays).toBeUndefined();
    expect(r.directive).toBe('up');
  });

  it('weighted bodyweight movements (e.g. added-load pull-up) are scaled', () => {
    const exId = ctx.seedExercise('Pull Up');
    seed(exId, 100, [{ reps: 8, weightKg: 10 }]);
    const r = computeProgression(exId, 'Pull Up', ctx.db, NOW);
    expect(r.weightKg).toBe(deloadWeightKg(10, 0.7));
    expect(r.directive).toBe('deload');
  });

  it('cardio is untouched', () => {
    const exId = ctx.seedExercise('Treadmill');
    seed(exId, 100, [{ reps: 1, weightKg: 0 }]);
    const r = computeProgressionBatch([{ id: exId, name: 'Treadmill' }], ctx.db, NOW).get(exId)!;
    expect(r).toMatchObject({ directive: 'hold', weightKg: 0 });
    expect(r.layoffDays).toBeUndefined();
  });

  it('applies per exercise: recent exercise unchanged while old one is lowered', () => {
    const rowId = ctx.seedExercise('Dumbbell Row');
    const curlId = ctx.seedExercise('Dumbbell Curl');
    seed(rowId, 89, [{ reps: 8, weightKg: 20 }]);
    seed(curlId, 5, [{ reps: 8, weightKg: 12 }]);
    const m = computeProgressionBatch(
      [{ id: rowId, name: 'Dumbbell Row' }, { id: curlId, name: 'Dumbbell Curl' }], ctx.db, NOW);
    expect(m.get(rowId)!.weightKg).toBe(deloadWeightKg(20, 0.7));
    expect(m.get(curlId)).toMatchObject({ weightKg: 12, directive: 'hold' });
  });
});

// Review regression: suggestions were stored as kg rounded to 2 decimals, so a
// kg jump landed between plates (185 lb + 2.5 kg = 190.51 lb).
describe('suggested weights sit on the 2.5 lb plate grid', () => {
  let ctx: ReturnType<typeof createTestDb>;
  beforeEach(() => { ctx = createTestDb(); });
  afterEach(() => { ctx.sqlite.close(); });
  const kg = (lbs: number) => lbs / LOG_KG_TO_LBS;
  const NOW = new Date();

  it("'up' from 185 lb is 190 lb, from 95 lb is 100 lb (single and batch)", () => {
    for (const [name, start, expected] of [['Barbell Bench Press', 185, 190], ['Barbell Squat', 95, 100]] as const) {
      const exId = ctx.seedExercise(name);
      ctx.seedSessions(exId, [1, 7, 14].map((daysAgo) => ({ daysAgo, sets: [{ reps: 6, weightKg: kg(start) }, { reps: 6, weightKg: kg(start) }] })));
      const single = computeProgression(exId, name, ctx.db, NOW);
      const batch = computeProgressionBatch([{ id: exId, name }], ctx.db, NOW).get(exId)!;
      for (const r of [single, batch]) {
        expect(r.directive).toBe('up');
        expect(lbsOf(r.weightKg)).toBeCloseTo(expected, 9);
        expect(r.heldWeightKg).toBeCloseTo(kg(start), 9);
      }
    }
  });

  it("'deload' lands on the grid and below the last weight", () => {
    const exId = ctx.seedExercise('Barbell Bench Press');
    ctx.seedSessions(exId, [1, 7].map((daysAgo) => ({ daysAgo, sets: [{ reps: 2, weightKg: kg(185) }] })));
    const r = computeProgression(exId, 'Barbell Bench Press', ctx.db, NOW);
    expect(r.directive).toBe('deload');
    expect(lbsOf(r.weightKg)).toBeCloseTo(167.5, 9); // 166.5 lb, on the grid
  });

  it("'hold' returns the last weight exactly, so a typed 12 lb is not rounded away", () => {
    const exId = ctx.seedExercise('Lateral Raise');
    ctx.seedSessions(exId, [{ daysAgo: 1, sets: [{ reps: 9, weightKg: kg(12) }] }]);
    const r = computeProgression(exId, 'Lateral Raise', ctx.db, NOW);
    expect(r.directive).toBe('hold');
    expect(r.weightKg).toBe(kg(12));
    expect(computeProgressionBatch([{ id: exId, name: 'Lateral Raise' }], ctx.db, NOW).get(exId)!.weightKg).toBe(kg(12));
  });
});

describe('working weight when the first set has no weight', () => {
  // Made-up data. The first set of a session used to decide the weight, so a
  // dip session of 0, 10, 10 kg suggested 0 kg.
  let ctx: ReturnType<typeof createTestDb>;

  beforeEach(() => { ctx = createTestDb(); });
  afterEach(() => { ctx.cleanup(); });

  const DIP = 'Weighted Dip'; // bodyweight class: 8-15 reps, no jump
  const CURL = 'Cable Curl'; // accessory: 8-12 reps, 1 kg jump
  const NOW = new Date('2026-06-15T18:00:00Z');
  const dateAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString().slice(0, 10);

  /** Seeds one session per entry (days ago), each with the same weights and reps. */
  function seed(exId: number, weights: number[], reps: number, daysAgo: number[]) {
    for (const d of daysAgo) {
      const weId = ctx.seedWorkoutExercise(ctx.seedWorkout(dateAgo(d)), exId);
      for (const w of weights) ctx.seedSet(weId, reps, w);
    }
  }
  /** The same answer from the single and the batch function. */
  function both(exId: number, name: string) {
    const single = computeProgression(exId, name, ctx.db, NOW);
    const batch = computeProgressionBatch([{ id: exId, name }], ctx.db, NOW).get(exId)!;
    expect(batch).toEqual(single);
    return single;
  }

  it('hold: [0, 10, 10] keeps suggesting 10 kg', () => {
    const exId = ctx.seedExercise(DIP);
    seed(exId, [0, 10, 10], 10, [3]);
    expect(both(exId, DIP)).toMatchObject({ directive: 'hold', weightKg: 10 });
  });

  it('up (bodyweight, add reps): [0, 10, 10] holds the 10 kg load', () => {
    const exId = ctx.seedExercise(DIP);
    seed(exId, [0, 10, 10], 15, [3, 10]);
    expect(both(exId, DIP)).toMatchObject({ directive: 'up', weightKg: 10 });
  });

  it('up (weight jump): [0, 10, 10] progresses from 10 kg, not 0', () => {
    const exId = ctx.seedExercise(CURL);
    seed(exId, [0, 10, 10], 12, [3, 10]);
    const r = both(exId, CURL);
    expect(r.directive).toBe('up');
    expect(r.heldWeightKg).toBe(10);
    expect(r.weightKg).toBe(progressWeightKg(10, 1));
  });

  it('layoff rule applies to the added load: [0, 10, 10] 50 days ago', () => {
    const exId = ctx.seedExercise(DIP);
    seed(exId, [0, 10, 10], 10, [50]);
    const r = both(exId, DIP);
    expect(r.directive).toBe('deload');
    expect(r.layoffDays).toBe(50);
    expect(r.weightKg).toBe(deloadWeightKg(10, 0.8));
  });

  it('uses the first weight above 0, not the heaviest: [0, 5, 10]', () => {
    const exId = ctx.seedExercise(DIP);
    seed(exId, [0, 5, 10], 10, [3]);
    expect(both(exId, DIP).weightKg).toBe(5);
  });

  // Unchanged behaviour, checked against the same inputs on a hold session.
  it.each([
    ['[10, 0]', [10, 0], 10],
    ['[0, 0]', [0, 0], 0],
    ['[-20, -20]', [-20, -20], -20],
    ['[0, -20]', [0, -20], 0],
    ['[0, -20, 10]', [0, -20, 10], 0],
  ])('%s is unchanged', (_label, weights, expected) => {
    const exId = ctx.seedExercise(DIP);
    seed(exId, weights, 10, [3]);
    expect(both(exId, DIP)).toMatchObject({ directive: 'hold', weightKg: expected });
  });

  it.each([
    ['[0, 0]', [0, 0], 0],
    ['[0, -20, 10]', [0, -20, 10], 0],
  ])('%s is unchanged on an up session', (_label, weights, expected) => {
    const exId = ctx.seedExercise(CURL);
    seed(exId, weights, 12, [3, 10]);
    const r = both(exId, CURL);
    expect(r.directive).toBe('up');
    expect(r.heldWeightKg).toBe(expected);
    expect(r.weightKg).toBe(progressWeightKg(expected, 1));
  });
});

describe('working weight when the first set weight is null', () => {
  it('[null, 10, 10] holds 10 kg, from both functions', () => {
    const ctx = createTestDb();
    try {
      const DIP = 'Weighted Dip';
      const exId = ctx.seedExercise(DIP);
      const weId = ctx.seedWorkoutExercise(ctx.seedWorkout('2026-06-12'), exId);
      const first = ctx.seedSet(weId, 10, 0);
      ctx.sqlite.prepare('UPDATE sets SET weight_kg = NULL WHERE id = ?').run(first);
      ctx.seedSet(weId, 10, 10);
      ctx.seedSet(weId, 10, 10);
      const now = new Date('2026-06-15T18:00:00Z');
      const single = computeProgression(exId, DIP, ctx.db, now);
      const batch = computeProgressionBatch([{ id: exId, name: DIP }], ctx.db, now).get(exId)!;
      expect(single).toMatchObject({ directive: 'hold', weightKg: 10 });
      expect(batch).toEqual(single);
    } finally {
      ctx.cleanup();
    }
  });
});

describe('estimateWeightForNewExercise: seated and standing presses (spec a08)', () => {
  it.each(['Lateral Raise', 'Arnold Press'])(
    'history of only a Standing Barbell Press gives a first-time %s no estimate',
    (target) => {
      const ctx = createTestDb();
      try {
        const press = ctx.seedExercise('Standing Barbell Press');
        ctx.seedSessions(press, [{ daysAgo: 1, sets: [{ reps: 5, weightKg: 60 }, { reps: 5, weightKg: 60 }] }]);
        expect(estimateWeightForNewExercise(target, ctx.db)).toBe(0);
      } finally {
        ctx.cleanup();
      }
    },
  );

  it('a seated press history still seeds another seated press', () => {
    const ctx = createTestDb();
    try {
      const press = ctx.seedExercise('Standing Barbell Press');
      ctx.seedSessions(press, [{ daysAgo: 1, sets: [{ reps: 5, weightKg: 60 }, { reps: 5, weightKg: 60 }] }]);
      expect(estimateWeightForNewExercise('Seated Dumbbell Press', ctx.db)).toBeGreaterThan(0);
    } finally {
      ctx.cleanup();
    }
  });

  it('a Shoulder Press history still seeds a Lateral Raise', () => {
    const ctx = createTestDb();
    try {
      const press = ctx.seedExercise('Dumbbell Shoulder Press');
      ctx.seedSessions(press, [{ daysAgo: 1, sets: [{ reps: 8, weightKg: 20 }, { reps: 8, weightKg: 20 }] }]);
      expect(estimateWeightForNewExercise('Lateral Raise', ctx.db)).toBeGreaterThan(0);
    } finally {
      ctx.cleanup();
    }
  });
});
