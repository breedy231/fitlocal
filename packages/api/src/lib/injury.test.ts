import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { InjuryRestriction } from 'fitlocal-shared';
import { restrictionReasons, buildExerciseFilter, getActiveRestriction } from './injury.js';
import { getMusclesForExercise } from './recovery.js';
import { generateWorkout, generateFromProgram } from './generator.js';
import { createTestDb } from './test-helpers.js';

const PT_RULES: InjuryRestriction = {
  id: 1,
  label: 'Neck / upper back',
  notes: null,
  startedAt: '2026-11-01',
  avoidPatterns: ['overhead', 'freeweight_push'],
  avoidMuscles: [],
  avoidExerciseIds: [],
  allowExerciseIds: [],
};

const ex = (name: string, equipment: string[] = [], id = 1) => ({ id, name, equipment: JSON.stringify(equipment) });
const removed = (name: string, equipment: string[] = []) => restrictionReasons(ex(name, equipment), PT_RULES).length > 0;

describe('restrictionReasons — PT rules (overhead + free-weight push)', () => {
  it.each([
    ['Barbell Shoulder Press', ['barbell']],
    ['Machine Shoulder Press', ['machine']],
    ['Cable Rope Overhead Triceps Extension', ['cable']],
    ['Arnold Dumbbell Press', ['dumbbell']],
    ['Push Press', ['barbell']],
    ['Dumbbell Pullover', ['dumbbell']],
    ['Single Arm Landmine Press', ['barbell']],
    ['Dumbbell Standing Hammer Curl To Front Press', ['dumbbell']],
    ['Kettlebell Single Arm Overhead Lunge', ['kettlebell']],
    ['Barbell Bench Press', ['barbell', 'flat-bench']],
    ['Dumbbell Incline Bench Press', ['dumbbell', 'incline-bench']],
    ['Dumbbell Fly', ['dumbbell']],
    ['Skullcrusher', []],
    ['Floor Press', []],
    ['Dumbbell Kickbacks', ['dumbbell']],
    ['Close-Grip Bench Press', ['barbell', 'flat-bench']],
    // "Reverse grip" is a hand position, not a reverse fly: still chest work
    ['Reverse Grip Dumbbell Fly', ['dumbbell']],
    ['Reverse-Grip Barbell Bench Press', ['barbell']],
    ['Reverse Grip Bench Press', ['barbell']],
    ['Reverse-Grip Dumbbell Fly', ['dumbbell']],
  ])('removes %s', (name, equipment) => {
    expect(removed(name, equipment)).toBe(true);
  });

  it.each([
    // Machine / cable / bodyweight pushing is allowed
    ['Machine Bench Press', ['machine']],
    ['Hammerstrength Chest Press', ['machine']],
    ['Smith Machine Bench Press', ['smith-machine', 'flat-bench']],
    ['Cable Crossover Fly', ['cable']],
    ['Machine Fly', ['machine']],
    ['Cable Tricep Pushdown', ['cable']],
    ['Push Up', []],
    ['Assisted Dip', ['machine']],
    // Pulling and legs are fine, including overhead pulling
    ['Lat Pulldown', ['cable']],
    ['Pull Up', []],
    ['Dumbbell Bent Over Reverse Fly', ['dumbbell']],
    ['Reverse Pec Deck', ['machine']],
    ['Rear Delt Fly', ['dumbbell']],
    ['Reverse Cable Crossover', ['cable']],
    ['Dumbbell Rear Delt Raise', ['dumbbell']],
    ['Barbell Row', ['barbell']],
    ['Barbell Back Squat', ['barbell']],
    ['Leg Press', ['machine']],
    ['Seated Machine Calf Press', ['machine']],
    ['Glute Kickback Machine', ['machine']],
  ])('keeps %s', (name, equipment) => {
    expect(removed(name, equipment)).toBe(false);
  });

  it('labels each matching pattern', () => {
    expect(restrictionReasons(ex('Dumbbell Shoulder Press', ['dumbbell']), PT_RULES))
      .toEqual(['Overhead', 'Free-weight pushing']);
  });
});

describe('restrictionReasons — overhead rule alone', () => {
  const OVERHEAD_ONLY: InjuryRestriction = { ...PT_RULES, avoidPatterns: ['overhead'] };
  const overheadRemoves = (name: string, id = 1, r = OVERHEAD_ONLY) =>
    restrictionReasons(ex(name, [], id), r).length > 0;

  it.each([
    'Seated Dumbbell Press',
    'Seated Barbell Press',
    'Standing Barbell Press',
    'Standing Kettlebell Press',
    'Dumbbell Seated Press',
    'Barbell Seated Press',
    'Dumbbell Seated Press Palms In',
    'Kettlebell Seated Press',
    'Standing-Dumbbell-Press',
  ])('removes %s', (name) => {
    expect(overheadRemoves(name)).toBe(true);
  });

  it.each([
    // A bare "Dumbbell Press" usually means the flat bench press.
    'Dumbbell Press',
    'Incline Dumbbell Press',
    // "Machine Seated Press" could be a chest press
    'Machine Seated Press',
    // Seated/standing, but not a free-weight press
    'Seated Cable Row',
    'Seated Dumbbell Curl',
    'Seated Leg Press',
    'Standing Calf Raise',
  ])('keeps %s', (name) => {
    expect(overheadRemoves(name)).toBe(false);
  });

  it('an allowed exercise id still wins over the rule', () => {
    const r = { ...OVERHEAD_ONLY, allowExerciseIds: [7] };
    expect(overheadRemoves('Seated Dumbbell Press', 7, r)).toBe(false);
  });
});

describe('restrictionReasons — muscles and per-exercise overrides', () => {
  it('removes by avoided muscle', () => {
    const r = { ...PT_RULES, avoidPatterns: [], avoidMuscles: ['biceps'] };
    expect(restrictionReasons(ex('Barbell Curl'), r)).toEqual(['Avoided muscle: biceps']);
    expect(restrictionReasons(ex('Barbell Row'), r)).toEqual([]);
  });

  it('allowExerciseIds overrides patterns', () => {
    const r = { ...PT_RULES, allowExerciseIds: [7] };
    expect(restrictionReasons(ex('Dumbbell Fly', ['dumbbell'], 7), r)).toEqual([]);
  });

  it('avoidExerciseIds wins over allowExerciseIds', () => {
    const r = { ...PT_RULES, avoidPatterns: [], avoidExerciseIds: [7], allowExerciseIds: [7] };
    expect(restrictionReasons(ex('Lat Pulldown', [], 7), r)).toEqual(['Avoided exercise']);
  });

  it('no restriction means no filter', () => {
    expect(buildExerciseFilter(null)).toBeUndefined();
  });
});

describe('generator honours the injury filter', () => {
  let ctx: ReturnType<typeof createTestDb>;
  beforeEach(() => {
    ctx = createTestDb();
    for (const [name, equip] of [
      ['Barbell Bench Press', ['barbell']],
      ['Dumbbell Shoulder Press', ['dumbbell']],
      ['Machine Bench Press', ['machine']],
      ['Machine Lateral Raise', ['machine']],
      ['Cable Tricep Pushdown', ['cable']],
      ['Cable Crossover Fly', ['cable']],
    ] as [string, string[]][]) ctx.seedExercise(name, 60, equip);
  });
  afterEach(() => ctx.cleanup());

  it('generateWorkout never picks a restricted exercise', () => {
    const w = generateWorkout('push', null, ctx.db, { exerciseFilter: buildExerciseFilter(PT_RULES), supersets: false });
    const names = w.exercises.map(e => e.name);
    expect(names).not.toContain('Barbell Bench Press');
    expect(names).not.toContain('Dumbbell Shoulder Press');
    expect(names).toContain('Machine Bench Press');
  });

  it('generateFromProgram drops restricted exercises and reports them', () => {
    const id = (n: string) => (ctx.sqlite.prepare('SELECT id FROM exercises WHERE name = ?').get(n) as { id: number }).id;
    const w = generateFromProgram('push', [
      { exerciseId: id('Barbell Bench Press'), exerciseName: 'Barbell Bench Press', targetSets: 3, targetReps: '8', restSeconds: null },
      { exerciseId: id('Machine Bench Press'), exerciseName: 'Machine Bench Press', targetSets: 3, targetReps: '8', restSeconds: null },
    ], ctx.db, { exerciseFilter: buildExerciseFilter(PT_RULES) });
    expect(w.exercises.map(e => e.name)).toEqual(['Machine Bench Press']);
    expect(w.injuryRemoved).toEqual(['Barbell Bench Press']);
  });

  it('getActiveRestriction ignores cleared rows', () => {
    ctx.sqlite.prepare(`INSERT INTO injury_restrictions (label, avoid_patterns, cleared_at) VALUES ('old', '["overhead"]', datetime('now'))`).run();
    expect(getActiveRestriction(ctx.db)).toBeNull();
    ctx.sqlite.prepare(`INSERT INTO injury_restrictions (label, avoid_patterns) VALUES ('neck', '["overhead"]')`).run();
    expect(getActiveRestriction(ctx.db)?.avoidPatterns).toEqual(['overhead']);
  });
});

describe('restrictionReasons: chest-only rule and seated presses (spec a08)', () => {
  const CHEST_ONLY: InjuryRestriction = { ...PT_RULES, avoidPatterns: [], avoidMuscles: ['chest'] };

  it.each(['Seated Dumbbell Press', 'Standing Barbell Press'])('a chest-only rule still removes %s', (name) => {
    expect(restrictionReasons(ex(name), CHEST_ONLY)).toEqual(['Avoided muscle: chest']);
  });

  it('a chest rule also removes "Dumbbell Seated Press" (was kept before; never looser)', () => {
    expect(restrictionReasons(ex('Dumbbell Seated Press'), CHEST_ONLY)).toEqual(['Avoided muscle: chest']);
  });

  it('a shoulders rule removes these presses', () => {
    const r = { ...CHEST_ONLY, avoidMuscles: ['shoulders'] };
    expect(restrictionReasons(ex('Seated Dumbbell Press'), r)).toEqual(['Avoided muscle: shoulders']);
  });

  it('the chest check does not leak into the cached muscle list', () => {
    restrictionReasons(ex('Standing Barbell Press'), CHEST_ONLY);
    expect(getMusclesForExercise('Standing Barbell Press')).toEqual(['shoulders']);
  });

  it('a chest-only rule still keeps a plain shoulder exercise', () => {
    expect(restrictionReasons(ex('Lateral Raise'), CHEST_ONLY)).toEqual([]);
  });
});
