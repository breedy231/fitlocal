// GET /programs/active enrichment, end to end through the real route (spec 39).
// calendar-rollups.test.ts covers the pointer (which day is current, advance,
// wrap, 404s); this file covers what the response adds to that day: progression,
// fuzzy exercise links, estimates for unmatched names, and the cardio block.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH. All data is made
// up, on dates in 2099 (2099-12-14 is a Monday).
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import { deloadWeightKg, progressWeightKg } from 'fitlocal-shared';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-programs-active-${randomUUID()}.db`);
const ORIGINAL_TZ = process.env.TZ;

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let drizzleDb: typeof import('../db.js').db;
let estimateWeightForNewExercise: typeof import('../lib/progression.js').estimateWeightForNewExercise;

beforeAll(async () => {
  process.env.TZ = 'UTC';
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const dbMod = await import('../db.js');
  sqlite = dbMod.sqlite;
  drizzleDb = dbMod.db;
  ({ estimateWeightForNewExercise } = await import('../lib/progression.js'));
  const { applyErrorHandler } = await import('../lib/http.js');
  const { programRoutes } = await import('./programs.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(programRoutes);
  await app.ready();
});

beforeEach(() => {
  // workouts cascade to workout_exercises and sets; programs to days, exercises and the pointer.
  for (const table of ['workouts', 'programs', 'exercises']) {
    sqlite.prepare(`DELETE FROM ${table}`).run();
  }
  freeze(TODAY_ISO);
});

afterEach(() => vi.useRealTimers());

afterAll(async () => {
  await app?.close();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

// Tuesday 2099-12-15, 12:00 pm Central. The Mon-Sun week started 2099-12-14.
const TODAY_ISO = '2099-12-15T18:00:00Z';
const TODAY = '2099-12-15';

function freeze(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const addExercise = (name: string) => Number(sqlite.prepare('INSERT INTO exercises (name) VALUES (?)').run(name).lastInsertRowid);

/** One workout on `date` with one set per entry of `reps` at `weightKg`. `completed` ticks the sets. */
function logSets(exerciseId: number, date: string, reps: number[], weightKg: number, completed = 1) {
  const workoutId = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run(date).lastInsertRowid);
  const weId = Number(
    sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)').run(workoutId, exerciseId).lastInsertRowid,
  );
  for (const r of reps) {
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, ?, ?, ?)').run(weId, r, weightKg, completed);
  }
}

interface RowSeed { name: string; exerciseId?: number | null; order?: number }

/** A program with one day holding `rows`, made active. Returns the program id and the day's row ids. */
function activateProgram(rows: RowSeed[], opts: { cardioPlan?: unknown; startDate?: string; dayIndex?: number; days?: number } = {}) {
  const programId = Number(
    sqlite.prepare('INSERT INTO programs (name, cardio_plan) VALUES (?, ?)').run('Active Test', opts.cardioPlan ? JSON.stringify(opts.cardioPlan) : null).lastInsertRowid,
  );
  const dayCount = opts.days ?? 1;
  const dayIds: number[] = [];
  for (let i = 0; i < dayCount; i++) {
    dayIds.push(Number(sqlite.prepare('INSERT INTO program_days (program_id, name, day_order) VALUES (?, ?, ?)').run(programId, `Day ${i + 1}`, i).lastInsertRowid));
  }
  const rowIds = rows.map((r, i) =>
    Number(
      sqlite
        .prepare('INSERT INTO program_exercises (program_day_id, exercise_name, exercise_id, display_order, target_sets, target_reps) VALUES (?, ?, ?, ?, 3, ?)')
        .run(dayIds[0], r.name, r.exerciseId ?? null, r.order ?? i, '8-10').lastInsertRowid,
    ),
  );
  sqlite
    .prepare('INSERT INTO active_program (program_id, start_date, current_day_index) VALUES (?, ?, ?)')
    .run(programId, opts.startDate ?? TODAY, opts.dayIndex ?? 0);
  return { programId, rowIds, dayIds };
}

interface ActiveRes {
  program: { id: number; name: string };
  dayIndex: number;
  totalDays: number;
  day: {
    name: string;
    exercises: {
      id: number;
      exerciseName: string;
      exerciseId: number | null;
      progression: 'up' | 'hold' | 'deload' | null;
      suggestedWeightKg: number;
      suggestedReps: number;
      repRange: { min: number; max: number; jump: number };
      isEstimate: boolean;
    }[];
  };
  cardio: { week: number; sessions: number[]; completedThisWeek: number } | null;
}

async function getActive(): Promise<ActiveRes> {
  const res = await app.inject({ method: 'GET', url: '/programs/active' });
  expect(res.statusCode).toBe(200);
  return res.json() as ActiveRes;
}

describe('progression for a linked exercise', () => {
  const BENCH = 'ActiveTest Barbell Bench Press'; // barbell compound: rep range 4-6, +2.5 kg

  it('up: top of the rep range in 2+ of the last 3 sessions', async () => {
    const id = addExercise(BENCH);
    for (const d of ['2099-12-01', '2099-12-03', '2099-12-05']) logSets(id, d, [6, 6, 6], 60);
    activateProgram([{ name: BENCH, exerciseId: id }]);

    const [ex] = (await getActive()).day.exercises;
    expect(ex).toMatchObject({
      exerciseId: id,
      progression: 'up',
      suggestedReps: 4,
      repRange: { min: 4, max: 6, jump: 2.5 },
      isEstimate: false,
    });
    // 60 kg + 2.5 kg = 137.8 lb, on the 2.5 lb plate grid = 137.5 lb
    expect(ex.suggestedWeightKg).toBeCloseTo(62.37, 2);
    expect(ex.suggestedWeightKg).toBe(progressWeightKg(60, 2.5));
  });

  it('hold: one middling session keeps the weight', async () => {
    const id = addExercise(BENCH);
    logSets(id, '2099-12-05', [5, 5, 5], 60);
    activateProgram([{ name: BENCH, exerciseId: id }]);

    const [ex] = (await getActive()).day.exercises;
    expect(ex).toMatchObject({ progression: 'hold', suggestedWeightKg: 60, suggestedReps: 5, isEstimate: false });
  });

  it('deload: below the bottom of the rep range in 2+ sessions', async () => {
    const id = addExercise(BENCH);
    for (const d of ['2099-12-03', '2099-12-05']) logSets(id, d, [3, 3, 3], 60);
    activateProgram([{ name: BENCH, exerciseId: id }]);

    const [ex] = (await getActive()).day.exercises;
    expect(ex.progression).toBe('deload');
    // 60 kg x 0.9 = 119 lb, on the 2.5 lb plate grid = 120 lb
    expect(ex.suggestedWeightKg).toBeCloseTo(54.43, 2);
    expect(ex.suggestedWeightKg).toBe(deloadWeightKg(60));
  });

  it('ignores sets that were planned but never ticked', async () => {
    const id = addExercise(BENCH);
    logSets(id, '2099-12-05', [6, 6, 6], 100, 0); // unticked: not "last time"
    logSets(id, '2099-12-03', [5, 5, 5], 60, 1);
    activateProgram([{ name: BENCH, exerciseId: id }]);

    const [ex] = (await getActive()).day.exercises;
    expect(ex).toMatchObject({ progression: 'hold', suggestedWeightKg: 60 });
  });
});

describe('unlinked exercises', () => {
  it('fuzzy-links a matching catalog exercise, returns its id, and writes the link back', async () => {
    const catalogId = addExercise('Fuzzlink Gizmo Row');
    logSets(catalogId, '2099-12-05', [10, 10, 10], 40);
    const { rowIds } = activateProgram([{ name: 'Fuzzlink Gizmo Pull' }]);
    const stored = () => sqlite.prepare('SELECT exercise_id FROM program_exercises WHERE id = ?').get(rowIds[0]) as { exercise_id: number | null };
    expect(stored().exercise_id).toBeNull();

    const first = (await getActive()).day.exercises[0];
    expect(first.exerciseId).toBe(catalogId);
    expect(first.progression).not.toBeNull(); // it went through computeProgression
    expect(stored().exercise_id).toBe(catalogId);

    const second = (await getActive()).day.exercises[0];
    expect(second.exerciseId).toBe(catalogId);
    expect(stored().exercise_id).toBe(catalogId);
  });

  it('with no match: progression is null and reps are the middle of the range', async () => {
    const { rowIds } = activateProgram([{ name: 'Zzyzx Qwerty Thing' }]);

    const [ex] = (await getActive()).day.exercises;
    expect(ex.exerciseId).toBeNull();
    expect(ex.progression).toBeNull();
    expect(ex.repRange).toEqual({ min: 8, max: 12, jump: 1 }); // accessory
    expect(ex.suggestedReps).toBe(10);
    const estimated = estimateWeightForNewExercise('Zzyzx Qwerty Thing', drizzleDb);
    expect(ex.suggestedWeightKg).toBe(estimated);
    expect(ex.isEstimate).toBe(estimated > 0);
    // Nothing was linked.
    expect(sqlite.prepare('SELECT exercise_id FROM program_exercises WHERE id = ?').get(rowIds[0])).toEqual({ exercise_id: null });
  });

  it('with no match but related history: the weight is the estimator\'s, and isEstimate is true', async () => {
    const curlId = addExercise('ActiveTest Dumbbell Curl');
    logSets(curlId, '2099-12-05', [10, 10, 10], 12);
    activateProgram([{ name: 'Zzyzx Bicep Curl' }]);

    const [ex] = (await getActive()).day.exercises;
    expect(ex.exerciseId).toBeNull();
    expect(ex.progression).toBeNull();
    const expected = estimateWeightForNewExercise('Zzyzx Bicep Curl', drizzleDb);
    expect(expected).toBeGreaterThan(0);
    expect(ex.suggestedWeightKg).toBe(expected);
    expect(ex.isEstimate).toBe(true);
  });
});

describe('ordering', () => {
  it('returns exercises in display_order, not insertion order', async () => {
    activateProgram([
      { name: 'Zzyzx Third', order: 2 },
      { name: 'Zzyzx First', order: 0 },
      { name: 'Zzyzx Second', order: 1 },
    ]);
    const names = (await getActive()).day.exercises.map((e) => e.exerciseName);
    expect(names).toEqual(['Zzyzx First', 'Zzyzx Second', 'Zzyzx Third']);
  });
});

describe('cardio block', () => {
  const PLAN = [
    { week: 1, sessions: [20, 30] },
    { week: 2, sessions: [30, 40] },
  ];
  let treadmillId: number;
  beforeEach(() => {
    treadmillId = addExercise('ActiveTest Treadmill Run');
  });

  it('has no cardio block without a cardio_plan', async () => {
    activateProgram([{ name: 'Zzyzx Thing' }]);
    expect((await getActive()).cardio).toBeNull();
  });

  it('picks the plan week from the start date: 8 days in is week 2', async () => {
    activateProgram([], { cardioPlan: PLAN, startDate: addDays(TODAY, -8) });
    expect((await getActive()).cardio).toEqual({ week: 2, sessions: [30, 40], completedThisWeek: 0 });
  });

  it.each([0, 6])('is week 1 when the program started %i days ago, week 2 on day 7', async (daysAgo) => {
    activateProgram([], { cardioPlan: PLAN, startDate: addDays(TODAY, -daysAgo) });
    expect((await getActive()).cardio).toMatchObject({ week: 1, sessions: [20, 30] });
  });

  it('is week 2 exactly 7 days in', async () => {
    activateProgram([], { cardioPlan: PLAN, startDate: addDays(TODAY, -7) });
    expect((await getActive()).cardio).toMatchObject({ week: 2 });
  });

  it('clamps to the last week once the plan has run out', async () => {
    activateProgram([], { cardioPlan: PLAN, startDate: addDays(TODAY, -100) });
    expect((await getActive()).cardio).toMatchObject({ week: 2, sessions: [30, 40] });
  });

  it('counts cardio workouts from this Mon-Sun week, not last week or unticked ones', async () => {
    activateProgram([], { cardioPlan: PLAN, startDate: addDays(TODAY, -8) });
    logSets(treadmillId, '2099-12-14', [1], 0); // Monday, this week: counts
    logSets(treadmillId, '2099-12-13', [1], 0); // Sunday, last week: does not
    logSets(treadmillId, '2099-12-15', [1], 0, 0); // today, never ticked: does not
    expect((await getActive()).cardio?.completedThisWeek).toBe(1);

    logSets(treadmillId, '2099-12-15', [1], 0); // today, ticked
    expect((await getActive()).cardio?.completedThisWeek).toBe(2);
  });

  // The route uses the shared CARDIO_PATTERN, plus a bare "Cardio" check (spec 98).
  it.each(['Treadmill Run', 'Elliptical Trainer', 'Cycling Intervals', 'Rowing Machine', 'Easy Cardio', 'Swimming Laps'])(
    'counts a "%s" workout',
    async (name) => {
      activateProgram([], { cardioPlan: PLAN, startDate: addDays(TODAY, -8) });
      logSets(addExercise(`ActiveTest ${name} Extra`), '2099-12-14', [1], 0);
      expect((await getActive()).cardio?.completedThisWeek).toBe(1);
    },
  );

  it('counts a Running workout and a Stationary Bike workout as 2', async () => {
    activateProgram([], { cardioPlan: PLAN, startDate: addDays(TODAY, -8) });
    logSets(addExercise('ActiveTest Running'), '2099-12-14', [1], 0);
    logSets(addExercise('ActiveTest Stationary Bike'), '2099-12-15', [1], 0);
    expect((await getActive()).cardio?.completedThisWeek).toBe(2);
  });

  it('counts one workout holding two cardio exercises once', async () => {
    activateProgram([], { cardioPlan: PLAN, startDate: addDays(TODAY, -8) });
    const workoutId = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run('2099-12-14').lastInsertRowid);
    for (const [i, name] of ['ActiveTest Running', 'ActiveTest Stationary Bike'].entries()) {
      const weId = Number(
        sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, ?)').run(workoutId, addExercise(name), i).lastInsertRowid,
      );
      sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, 1, 0, 1)').run(weId);
    }
    expect((await getActive()).cardio?.completedThisWeek).toBe(1);
  });

  it('counts an exercise named just "Cardio"', async () => {
    activateProgram([], { cardioPlan: PLAN, startDate: addDays(TODAY, -8) });
    logSets(addExercise('Cardio'), '2099-12-14', [1], 0);
    expect((await getActive()).cardio?.completedThisWeek).toBe(1);
  });

  it('does not count "Cable Crunch"', async () => {
    activateProgram([], { cardioPlan: PLAN, startDate: addDays(TODAY, -8) });
    logSets(addExercise('ActiveTest Cable Crunch'), '2099-12-14', [15], 20);
    expect((await getActive()).cardio?.completedThisWeek).toBe(0);
  });

  it('a program day listing "Running" gets the cardio rep range and weight 0', async () => {
    activateProgram([{ name: 'Running' }]);
    const [ex] = (await getActive()).day.exercises;
    expect(ex.repRange).toEqual({ min: 1, max: 1, jump: 0 });
    expect(ex.suggestedWeightKg).toBe(0);
  });

  it('does not count a strength workout', async () => {
    activateProgram([], { cardioPlan: PLAN, startDate: addDays(TODAY, -8) });
    logSets(addExercise('ActiveTest Barbell Bench Press'), '2099-12-14', [5], 60);
    expect((await getActive()).cardio?.completedThisWeek).toBe(0);
  });
});

describe('day index', () => {
  it('wraps a current_day_index larger than the day count', async () => {
    activateProgram([{ name: 'Zzyzx Thing' }], { days: 3, dayIndex: 5 });
    // 5 % 3 = 2, the third day. It holds no exercises (rows hang on day 1).
    const res = await getActive();
    expect(res.dayIndex).toBe(5);
    expect(res.totalDays).toBe(3);
    expect(res.day.name).toBe('Day 3');
    expect(res.day.exercises).toEqual([]);
  });

  // A program can reach zero days after its days are deleted. That is not an
  // error: the answer is the program with no next day (`day: null`).
  it('a program with no days answers 200 with day: null', async () => {
    const { programId } = activateProgram([], { days: 0 });
    const res = await app.inject({ method: 'GET', url: '/programs/active' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ program: { id: programId, name: 'Active Test' }, dayIndex: 0, totalDays: 0, day: null, cardio: null });
  });

  it('a program with no days and a cardio plan still answers cardio: null', async () => {
    activateProgram([], { days: 0, cardioPlan: [{ week: 1, sessions: [20, 30] }] });
    const res = await app.inject({ method: 'GET', url: '/programs/active' });
    expect(res.statusCode).toBe(200);
    expect(res.json().cardio).toBeNull();
  });

  it('advance on a program with no days answers 200 and leaves the pointer alone', async () => {
    activateProgram([], { days: 0, dayIndex: 2 });
    const res = await app.inject({ method: 'POST', url: '/programs/active/advance' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ dayIndex: 0, totalDays: 0 });
    expect(sqlite.prepare('SELECT current_day_index AS i FROM active_program').get()).toEqual({ i: 2 });
  });
});
