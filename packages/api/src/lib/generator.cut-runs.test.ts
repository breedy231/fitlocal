// Goal 'cut' puts running back in the cardio slot, up to CUT_RUNS_PER_WEEK a
// week (spec 28). Dates are explicit so the tests don't depend on the clock:
// Wed 2026-12-09, so this week's Monday is 2026-12-07 and the Sunday before is 12-06.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CUT_RUNS_PER_WEEK } from 'fitlocal-shared';
import { generateWorkout, generateFromProgram, type ProgramExerciseInput } from './generator.js';
import { countRunsThisWeek } from './runs.js';
import { createTestDb } from './test-helpers.js';

const TODAY = '2026-12-09';
let ctx: ReturnType<typeof createTestDb>;

beforeEach(() => {
  ctx = createTestDb();
  for (const name of [
    'Barbell Bench Press', 'Dumbbell Incline Bench Press', 'Machine Fly', 'Dumbbell Shoulder Press',
    'Lateral Raise', 'Cable Tricep Extension', 'Cable Crunch', 'Plank',
    // The gym profile's cardio: one run, one low-impact machine.
    'Running - Treadmill', 'Stationary Bike',
  ]) ctx.seedExercise(name);
});
afterEach(() => ctx.cleanup());

/** A finished (or, with completed = 0, only planned) cardio set on `date`. */
function logCardio(name: string, date: string, completed = 1) {
  const exId = ctx.seedExercise(name);
  const weId = ctx.seedWorkoutExercise(ctx.seedWorkout(date), exId);
  ctx.seedSet(weId, 1, 0, 0, completed);
}

const cut = { trainingMode: 'leanout' as const, goal: 'cut' as const, supersets: false, today: TODAY };
const cardioOf = (w: ReturnType<typeof generateWorkout>) => w.exercises.filter(e => e.isCardio).map(e => e.name);

describe('countRunsThisWeek', () => {
  it('counts distinct days from Monday through today, today included', () => {
    expect(countRunsThisWeek(ctx.db, TODAY)).toBe(0);
    logCardio('Running - Treadmill', '2026-12-07');
    logCardio('Running', '2026-12-08');
    logCardio('Running - Treadmill', TODAY);
    expect(countRunsThisWeek(ctx.db, TODAY)).toBe(3);
  });

  it('two runs on one day count once', () => {
    logCardio('Running - Treadmill', '2026-12-08');
    logCardio('Running', '2026-12-08');
    expect(countRunsThisWeek(ctx.db, TODAY)).toBe(1);
  });

  it('a run last Sunday belongs to last week', () => {
    logCardio('Running', '2026-12-06');
    expect(countRunsThisWeek(ctx.db, TODAY)).toBe(0);
  });

  it('ignores unticked (planned) runs, non-running cardio and later days', () => {
    logCardio('Running - Treadmill', '2026-12-08', 0);
    logCardio('Stationary Bike', '2026-12-08');
    logCardio('Running', '2026-12-10'); // after "today"
    expect(countRunsThisWeek(ctx.db, TODAY)).toBe(0);
  });

  it('a Monday counts itself as the start of the week', () => {
    logCardio('Running', '2026-12-07');
    expect(countRunsThisWeek(ctx.db, '2026-12-07')).toBe(1);
    expect(countRunsThisWeek(ctx.db, '2026-12-13')).toBe(1); // Sunday of the same week
    expect(countRunsThisWeek(ctx.db, '2026-12-14')).toBe(0); // next Monday
  });
});

describe('generateWorkout, goal cut', () => {
  it('0 runs this week: picks the run', () => {
    const w = generateWorkout('push', null, ctx.db, cut);
    expect(cardioOf(w)).toEqual(['Running - Treadmill']);
    expect(w.runsThisWeek).toBe(0);
    expect(w.runsTarget).toBe(CUT_RUNS_PER_WEEK);
  });

  it('2 runs this week: still picks the run', () => {
    logCardio('Running - Treadmill', '2026-12-07');
    logCardio('Running', '2026-12-08');
    const w = generateWorkout('push', null, ctx.db, cut);
    expect(cardioOf(w)).toEqual(['Running - Treadmill']);
    expect(w.runsThisWeek).toBe(2);
  });

  it('3 runs this week (today included): low-impact cardio', () => {
    logCardio('Running - Treadmill', '2026-12-07');
    logCardio('Running', '2026-12-08');
    logCardio('Running - Treadmill', TODAY);
    const w = generateWorkout('push', null, ctx.db, cut);
    expect(cardioOf(w)).toEqual(['Stationary Bike']);
    expect(w.runsThisWeek).toBe(3);
    expect(w.runsTarget).toBe(3);
  });

  it('profile with no running exercise: low-impact pick, like lean-out', () => {
    ctx.sqlite.prepare("DELETE FROM exercises WHERE name = 'Running - Treadmill'").run();
    const w = generateWorkout('push', null, ctx.db, cut);
    expect(cardioOf(w)).toEqual(['Stationary Bike']);
    expect(w.runsThisWeek).toBe(0);
  });

  it('a run logged only last Sunday counts 0', () => {
    logCardio('Running', '2026-12-06');
    const w = generateWorkout('push', null, ctx.db, cut);
    expect(w.runsThisWeek).toBe(0);
    expect(cardioOf(w)).toEqual(['Running - Treadmill']);
  });

  it('keeps one cardio slot and every strength slot, like lean-out', () => {
    const lean = generateWorkout('push', null, ctx.db, { ...cut, goal: 'leanout' });
    const w = generateWorkout('push', null, ctx.db, cut);
    expect(cardioOf(w)).toHaveLength(1);
    expect(w.exercises.filter(e => !e.isCardio)).toHaveLength(lean.exercises.filter(e => !e.isCardio).length);
    expect(w.trainingMode).toBe('leanout');
    expect(w.isInCut).toBe(false);
  });
});

describe('goal cut leaves the other paths alone', () => {
  it('goal leanout: low-impact cardio, no run fields', () => {
    for (let i = 0; i < 5; i++) {
      const w = generateWorkout('push', null, ctx.db, { ...cut, goal: 'leanout' });
      expect(cardioOf(w)).toEqual(['Stationary Bike']);
      expect(w.runsThisWeek).toBeUndefined();
      expect(w.runsTarget).toBeUndefined();
    }
  });

  it('normal mode and legacy cut ignore the goal entirely', () => {
    const normal = generateWorkout('push', null, ctx.db, { supersets: false, today: TODAY });
    expect(normal.runsThisWeek).toBeUndefined();
    // Goal 'cut' that is not on yet (training mode normal / legacy cut): no run rule.
    const pending = generateWorkout('push', null, ctx.db, { trainingMode: 'normal', goal: 'cut', supersets: false, today: TODAY });
    expect(pending.runsThisWeek).toBeUndefined();
    const legacy = generateWorkout('push', null, ctx.db, { trainingMode: 'cut', goal: 'cut', supersets: false, today: TODAY });
    expect(legacy.runsThisWeek).toBeUndefined();
    expect(cardioOf(legacy)).toHaveLength(2);
  });
});

describe('generateFromProgram, goal cut', () => {
  const benchId = () => (ctx.sqlite.prepare('SELECT id FROM exercises WHERE name = ?').get('Barbell Bench Press') as { id: number }).id;
  const day = (): ProgramExerciseInput[] => [
    { exerciseId: benchId(), exerciseName: 'Barbell Bench Press', targetSets: 3, targetReps: '6', restSeconds: 120 },
  ];

  it('adds the run counts; the program is still followed as written', () => {
    logCardio('Running', '2026-12-08');
    const w = generateFromProgram('push', day(), ctx.db, { trainingMode: 'leanout', goal: 'cut', today: TODAY });
    expect(w.runsThisWeek).toBe(1);
    expect(w.runsTarget).toBe(3);
    expect(w.exercises.map(e => e.name)).toEqual(['Barbell Bench Press']);
  });

  it('no run fields for lean-out or normal', () => {
    const lean = generateFromProgram('push', day(), ctx.db, { trainingMode: 'leanout', goal: 'leanout', today: TODAY });
    expect(lean.runsThisWeek).toBeUndefined();
    expect(generateFromProgram('push', day(), ctx.db, { today: TODAY }).runsTarget).toBeUndefined();
  });
});
