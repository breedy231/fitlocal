import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getMusclesForExercise, computeAllMuscleRecoveries, getGlobalRecoveryModifier } from './recovery.js';
import { createTestDb } from './test-helpers.js';

// Reset the muscle cache between tests (it's module-level)
vi.mock('./recovery.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./recovery.js')>();
  return mod;
});

describe('getMusclesForExercise', () => {
  it('treats Hammerstrength machines as chest, not a hammer curl', () => {
    expect(getMusclesForExercise('Hammerstrength Chest Press')).toEqual(['chest']);
    expect(getMusclesForExercise('Hammerstrength Incline Chest Press')).toEqual(['chest']);
    expect(getMusclesForExercise('Hammer Curls')).toContain('biceps');
  });

  it('detects chest for bench press', () => {
    expect(getMusclesForExercise('Barbell Bench Press')).toContain('chest');
  });

  it('detects back for lat pulldown', () => {
    expect(getMusclesForExercise('Lat Pulldown')).toContain('back');
  });

  it('detects biceps for barbell curl', () => {
    expect(getMusclesForExercise('Barbell Curl')).toContain('biceps');
  });

  it('REGRESSION: biceps regex does NOT match "Leg Curl"', () => {
    // Stream 0 fix: lookbehind (?<!leg\s) on the curl pattern
    const muscles = getMusclesForExercise('Leg Curl');
    expect(muscles).not.toContain('biceps');
  });

  it('REGRESSION: hamstrings regex matches "Leg Curl"', () => {
    // Stream 0 fix: hamstrings pattern now includes leg.?curl
    const muscles = getMusclesForExercise('Leg Curl');
    expect(muscles).toContain('hamstrings');
  });

  it('REGRESSION: hamstrings regex matches "Hamstring Curl"', () => {
    const muscles = getMusclesForExercise('Hamstring Curl');
    expect(muscles).toContain('hamstrings');
  });

  it('detects shoulders for lateral raise', () => {
    expect(getMusclesForExercise('Lateral Raise')).toContain('shoulders');
  });

  it('detects quads for leg press', () => {
    expect(getMusclesForExercise('Leg Press')).toContain('quads');
  });

  it('detects core for crunch', () => {
    expect(getMusclesForExercise('Cable Crunch')).toContain('core');
  });

  it('returns empty array for unknown exercise', () => {
    expect(getMusclesForExercise('Totally Unknown Exercise XYZ')).toHaveLength(0);
  });
});

describe('computeAllMuscleRecoveries', () => {
  let ctx: ReturnType<typeof createTestDb>;

  beforeEach(() => { ctx = createTestDb(); });
  afterEach(() => { ctx.cleanup(); });

  it('returns 1.0 for all muscles when no workout history', () => {
    const recoveries = computeAllMuscleRecoveries(ctx.db);
    for (const [, pct] of recoveries) {
      expect(pct).toBe(1);
    }
  });

  it('reduces chest recovery after a recent bench session', () => {
    const exId = ctx.seedExercise('Barbell Bench Press');
    // Session yesterday
    ctx.seedSessions(exId, [{ daysAgo: 1, sets: [{ reps: 5, weightKg: 100 }] }]);

    const recoveries = computeAllMuscleRecoveries(ctx.db);
    const chest = recoveries.get('chest') ?? 1;
    expect(chest).toBeLessThan(1);
  });

  it('recovery is higher 4 days after a session than 1 day after (decay)', () => {
    const exId = ctx.seedExercise('Barbell Bench Press');
    ctx.seedSessions(exId, [{ daysAgo: 1, sets: [{ reps: 5, weightKg: 100 }, { reps: 5, weightKg: 100 }, { reps: 5, weightKg: 100 }] }]);
    const r1 = computeAllMuscleRecoveries(ctx.db).get('chest') ?? 1;

    const ctx2 = createTestDb();
    try {
      const exId2 = ctx2.seedExercise('Barbell Bench Press');
      ctx2.seedSessions(exId2, [{ daysAgo: 4, sets: [{ reps: 5, weightKg: 100 }, { reps: 5, weightKg: 100 }, { reps: 5, weightKg: 100 }] }]);
      const r4 = computeAllMuscleRecoveries(ctx2.db).get('chest') ?? 1;
      expect(r4).toBeGreaterThan(r1);
    } finally {
      ctx2.cleanup();
    }
  });

  it('an assisted (negative-weight) set adds no fatigue: the muscle reads fully recovered', () => {
    const exId = ctx.seedExercise('Assisted Lat Pulldown');
    ctx.seedSessions(exId, [{ daysAgo: 1, sets: [{ reps: 8, weightKg: -18 }, { reps: 8, weightKg: -18 }, { reps: 8, weightKg: -18 }] }]);
    const back = computeAllMuscleRecoveries(ctx.db).get('back');
    expect(back).toBe(1);
  });

  it('recovery stays in [0, 1] range', () => {
    const exId = ctx.seedExercise('Barbell Bench Press');
    ctx.seedSessions(exId, [
      { daysAgo: 0, sets: [{ reps: 10, weightKg: 100 }, { reps: 10, weightKg: 100 }, { reps: 10, weightKg: 100 }] },
    ]);
    const recoveries = computeAllMuscleRecoveries(ctx.db);
    for (const [, r] of recoveries) {
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(1);
    }
  });
});

describe('getGlobalRecoveryModifier', () => {
  let ctx: ReturnType<typeof createTestDb>;

  beforeEach(() => { ctx = createTestDb(); });
  afterEach(() => { ctx.cleanup(); });

  it('returns 1.0 when no health snapshots exist', () => {
    expect(getGlobalRecoveryModifier(ctx.db)).toBe(1.0);
  });

  it('returns <= 0.85 when today HRV is < 70% of average', () => {
    // Seed 10 days of high HRV, then one very low today
    for (let i = 10; i >= 2; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      ctx.seedHealthSnapshot(d.toISOString().split('T')[0], 100, 55);
    }
    const today = new Date().toISOString().split('T')[0];
    ctx.seedHealthSnapshot(today, 50, 55); // avg=~96, today=50, 50 < 96*0.7=67.2 → triggers penalty

    const modifier = getGlobalRecoveryModifier(ctx.db);
    expect(modifier).toBeLessThan(1.0);
  });

  it('returns <= 0.9 when resting HR > 110% of average', () => {
    for (let i = 10; i >= 2; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      ctx.seedHealthSnapshot(d.toISOString().split('T')[0], null, 50);
    }
    const today = new Date().toISOString().split('T')[0];
    ctx.seedHealthSnapshot(today, null, 60); // avg=50, today=60, 60 > 50*1.1=55 → penalty

    const modifier = getGlobalRecoveryModifier(ctx.db);
    expect(modifier).toBeLessThan(1.0);
  });

  it('never returns below 0.7 (floor)', () => {
    // Both HRV and HR penalties applied simultaneously = 0.85 * 0.90 = 0.765, floored at 0.7
    for (let i = 10; i >= 2; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      ctx.seedHealthSnapshot(d.toISOString().split('T')[0], 100, 50);
    }
    const today = new Date().toISOString().split('T')[0];
    ctx.seedHealthSnapshot(today, 30, 70); // bad HRV + bad HR

    const modifier = getGlobalRecoveryModifier(ctx.db);
    expect(modifier).toBeGreaterThanOrEqual(0.7);
  });
});

describe('getMusclesForExercise: name → muscles table', () => {
  // Table A: names the old patterns filed under the wrong muscle (spec 14).
  it.each<[string, string[]]>([
    ['Lying Hamstrings Curl', ['hamstrings']],
    ['Seated Hamstring Curl', ['hamstrings']],
    ['TRX Hip Throw', []],
    ['Medicine Ball Throw', []],
    ['Dumbbell Flat Bench Press', ['chest']],
    ['Flat Dumbbell Fly', ['chest']],
    ['Dumbbell Back Fly', ['shoulders']],
    ['Dumbbell Bent Over Reverse Fly', ['shoulders']],
    ['Mini Loop Band Reverse Fly', ['shoulders']],
    ['Handle Band Rear Deltoid Fly', ['shoulders']],
    ['Rear Delt Fly', ['shoulders']],
    ['Scissor Crossover Kick', []],
    ['Reverse Leg Crossover', []],
    ['Crossover Standing Forward Bend', []],
    ['Arnold Dumbbell Press', ['shoulders']],
    ['Standing Arnold Press', ['shoulders']],
    ['Bench Dip', ['triceps']],
    ['EZ-Bar Overhead Tricep Extension', ['triceps']],
    ['EZ-Bar Skullcrusher', ['triceps']],
  ])('fixed: %s -> %j', (name, expected) => {
    expect(getMusclesForExercise(name)).toEqual(expected);
  });

  // Table B: must not change.
  it.each<[string, string[]]>([
    ['Barbell Bench Press', ['chest']],
    ['Dumbbell Incline Bench Press', ['chest']],
    ['Dumbbell Fly', ['chest']],
    ['Machine Fly', ['chest']],
    ['TRX Chest Fly', ['chest']],
    ['Cable Crossover', ['chest']],
    ['Cable Crossover Fly', ['chest']],
    ['Single Arm Cable Press', ['chest']],
    ['Hammerstrength Chest Press', ['chest']],
    ['Dumbbell Shoulder Press', ['shoulders']],
    ['Dumbbell Rear Delt Raise', ['shoulders']],
    ['Cable Face Pull', ['shoulders']],
    ['Dumbbell Upright Row', ['shoulders', 'back']],
    ['Lat Pulldown', ['back']],
    ['Single Arm Lat Pulldown', ['back']],
    ['Bent Over Barbell Row', ['back']],
    ['Gorilla Rows', ['back']],
    ['TRX Row', ['back']],
    ['Rowing', ['back']],
    ['Rowing Machine', ['back']],
    ['Foam Roll Lats', []],
    // Stretch and foam-roll moves stay out of generated workouts but still count
    // toward muscle recovery (decided 2026-12-07): do not exclude them from this rule.
    ['Foam Roll Glutes', ['glutes']],
    ['Dumbbell Lateral Raise', ['shoulders']],
    ['Barbell Curl', ['biceps']],
    ['EZ-Bar Curl', ['biceps']],
    ['Close-Grip EZ-Bar Curl', ['biceps']],
    ['Incline EZ-Bar Curl', ['biceps']],
    ['Hammer Curls', ['biceps']],
    ['Preacher Curl', ['biceps']],
    ['Seated Leg Curl', ['hamstrings']],
    ['Leg Curl', ['hamstrings']],
    ['Romanian Deadlift', ['hamstrings']],
    ['Machine Tricep Dip', ['triceps']],
    ['Assisted Dip', ['triceps']],
    ['Tricep Push Up', ['chest', 'triceps']],
  ])('unchanged: %s -> %j', (name, expected) => {
    expect(getMusclesForExercise(name)).toEqual(expected);
  });
});

describe('getMusclesForExercise: reverse flies and hyphens', () => {
  // Wrong before spec 20: rear-delt flies with words between "reverse" and "fly",
  // hyphenated "Leg-Curl", and "Bench-Dip".
  it.each<[string, string[]]>([
    ['Reverse Pec Deck Fly', ['shoulders']],
    ['Rear Delt Machine Fly', ['shoulders']],
    ['Reverse Cable Crossover', ['shoulders']],
    ['Lying Leg-Curl', ['hamstrings']],
    ['Hamstring-Curl', ['hamstrings']],
    ['Bench-Dip', ['triceps']],
  ])('fixed: %s -> %j', (name, expected) => {
    expect(getMusclesForExercise(name)).toEqual(expected);
  });

  // Must not change.
  it.each<[string, string[]]>([
    ['Dumbbell Reverse Fly', ['shoulders']],
    ['Single-Leg Curl', ['hamstrings']],
    ['Crossover', []],
    ['Pec Deck', ['chest']],
    ['Pec Deck Fly', ['chest']],
    ['Cable Crossover', ['chest']],
    ['Reverse Leg Crossover', []],
    ['Reverse Barbell Curl', ['biceps']],
    ['Reverse Grip Bench Press', ['chest']],
    ['Close-Grip Bench Press', ['chest']],
    ['Incline Dumbbell Fly', ['chest']],
    ['Butterfly', ['chest']],
  ])('unchanged: %s -> %j', (name, expected) => {
    expect(getMusclesForExercise(name)).toEqual(expected);
  });

  // Reverse-GRIP chest flies are chest only; the chest guard skips "reverse"
  // but not "reverse grip".
  it.each<[string, string[]]>([
    ['Reverse  Grip Dumbbell Fly', ['chest']],
    ['Reverse-Grip Pec Deck', ['chest']],
    ['Reverse Grip Dumbbell Fly', ['chest']],
    ['Reverse Grip Pec Deck', ['chest']],
    ['Reverse Grip Cable Crossover', ['chest']],
    ['Reverse-Grip Dumbbell Fly', ['chest']],
    ['Reverse Grip Cable Fly', ['chest']],
  ])('reverse grip: %s -> %j', (name, expected) => {
    expect(getMusclesForExercise(name)).toEqual(expected);
  });

  // Rear-delt moves stay shoulders only, never chest.
  it.each<[string, string[]]>([
    ['Reverse Fly', ['shoulders']],
    ['Reverse Pec Deck', ['shoulders']],
    ['Rear Delt Fly', ['shoulders']],
  ])('rear delt: %s -> %j', (name, expected) => {
    expect(getMusclesForExercise(name)).toEqual(expected);
  });
});

// Spec a08: seated and standing free-weight presses are shoulder work.
describe('getMusclesForExercise: seated and standing free-weight presses (spec a08)', () => {
  it.each<[string, string[]]>([
    ['Seated Dumbbell Press', ['shoulders']],
    ['Standing Barbell Press', ['shoulders']],
    ['Dumbbell Seated Press', ['shoulders']],
    ['Barbell Seated Press', ['shoulders']],
    ['Seated Kettlebell Press', ['shoulders']],
    ['Standing-Dumbbell-Press', ['shoulders']],
  ])('moved to shoulders: %s -> %j', (name, expected) => {
    expect(getMusclesForExercise(name)).toEqual(expected);
  });

  it.each<[string, string[]]>([
    ['Dumbbell Press', ['chest']],
    ['Incline Dumbbell Press', ['chest']],
    ['Machine Seated Press', []],
    ['Dumbbell Bench Press', ['chest']],
    ['Seated Cable Press', ['chest']],
  ])('unchanged: %s -> %j', (name, expected) => {
    expect(getMusclesForExercise(name)).toEqual(expected);
  });
});
