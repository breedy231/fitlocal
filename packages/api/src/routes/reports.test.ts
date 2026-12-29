// Hermetic tests for the reports route's weight-based aggregations. Regression
// guard for issue #57: legacy cardio rows (e.g. "Rowing") stored distance in
// weight_kg before distance_meters became a first-class column, so any
// weight-based stat that didn't exclude cardio surfaced nonsense (a ~5,050 lb
// rower in Personal Records). We point DATABASE_PATH at a throwaway DB BEFORE
// importing db.js, build + seed the tables, then register the reports routes on
// a Fastify instance and hit them via inject.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import type DatabaseType from 'better-sqlite3';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-reports-${randomUUID()}.db`);

let sqlite: DatabaseType.Database;
let app: FastifyInstance;
let localDate: typeof import('../lib/session-window.js').localDate;
let getMusclesForExercise: typeof import('../lib/recovery.js').getMusclesForExercise;

beforeAll(async () => {
  // db.ts creates indexes on these tables at import time, so they must exist
  // first. Build + seed on a pre-connection, then let the singleton open it.
  const seed = new Database(TMP_DB);
  seed.pragma('journal_mode = WAL');
  seed.exec(`
    CREATE TABLE workouts (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, notes TEXT);
    CREATE TABLE exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
      primary_muscles TEXT DEFAULT '[]', secondary_muscles TEXT DEFAULT '[]',
      equipment TEXT DEFAULT '[]', movement_type TEXT, description TEXT,
      image_url TEXT, wger_id INTEGER, rest_seconds INTEGER DEFAULT 60
    );
    CREATE TABLE workout_exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workout_id INTEGER NOT NULL, exercise_id INTEGER NOT NULL, display_order INTEGER DEFAULT 0
    );
    CREATE TABLE sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT, workout_exercise_id INTEGER NOT NULL,
      reps INTEGER, weight_kg REAL, duration_seconds INTEGER, distance_meters REAL,
      is_warmup INTEGER DEFAULT 0, multiplier REAL DEFAULT 1.0, completed INTEGER DEFAULT 0
    );
    CREATE TABLE health_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL UNIQUE, body_weight_kg REAL
    );
  `);

  // Strength: Barbell Bench Press, top working set 100 kg x 5.
  // Cardio: Rowing with a legacy meters-in-weight_kg value (2290 kg ~= 5,050 lb)
  // — exactly the bogus PR from issue #57.
  seed.exec(`
    INSERT INTO exercises (id, name) VALUES
      (1, 'Barbell Bench Press'),
      (2, 'Rowing');
    INSERT INTO workouts (id, date, notes) VALUES
      (1, '2026-06-01', 'push'),
      (2, '2026-06-08', 'push');
    INSERT INTO workout_exercises (id, workout_id, exercise_id) VALUES
      (1, 1, 1), (2, 1, 2), (3, 2, 1), (4, 2, 2);
    INSERT INTO sets (workout_exercise_id, reps, weight_kg, distance_meters, is_warmup, multiplier, completed) VALUES
      (1, 5, 90, NULL, 0, 1.0, 1),
      (2, 23, 2153.2, NULL, 0, 1.0, 1),
      (3, 5, 100, NULL, 0, 1.0, 1),
      (4, 25, 2290.6, NULL, 0, 1.0, 1);
  `);
  seed.close();

  process.env.DATABASE_PATH = TMP_DB;
  sqlite = (await import('../db.js')).sqlite;
  const { reportRoutes } = await import('./reports.js');
  ({ localDate } = await import('../lib/session-window.js'));
  ({ getMusclesForExercise } = await import('../lib/recovery.js'));

  app = Fastify();
  await app.register(reportRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

async function getJson(url: string): Promise<any> {
  const res = await app.inject({ method: 'GET', url });
  return res.json();
}

describe('GET /reports/personal-records', () => {
  it('excludes cardio (Rowing) so no impossible weight is surfaced', async () => {
    const body = await getJson('/reports/personal-records');
    const names = body.records.map((r: any) => r.exerciseName);
    expect(names).toContain('Barbell Bench Press');
    expect(names).not.toContain('Rowing');
    // No record should carry the bogus multi-thousand-kg weight.
    expect(body.records.every((r: any) => r.maxWeightKg < 500)).toBe(true);
    const bench = body.records.find((r: any) => r.exerciseName === 'Barbell Bench Press');
    expect(bench.maxWeightKg).toBe(100);
  });
});

describe('GET /reports/exercise-progression', () => {
  it('returns an empty series for a cardio exercise', async () => {
    const body = await getJson('/reports/exercise-progression?exerciseId=2');
    expect(body.exerciseName).toBe('Rowing');
    expect(body.dataPoints).toEqual([]);
  });

  it('still returns a real series for a strength exercise', async () => {
    const body = await getJson('/reports/exercise-progression?exerciseId=1');
    expect(body.exerciseName).toBe('Barbell Bench Press');
    expect(body.dataPoints.length).toBe(2);
    expect(Math.max(...body.dataPoints.map((d: any) => d.maxWeight))).toBe(100);
  });
});

describe('GET /reports/exercises-with-history', () => {
  it('omits cardio from the progression picker', async () => {
    const body = await getJson('/reports/exercises-with-history');
    const names = body.exercises.map((e: any) => e.name);
    expect(names).toContain('Barbell Bench Press');
    expect(names).not.toContain('Rowing');
  });
});

describe('GET /reports/summary', () => {
  it('excludes cardio from total volume so legacy meters do not inflate lbs', async () => {
    const body = await getJson('/reports/summary');
    // Only the two bench sets count: 5*90 + 5*100 = 950 kg. The rowing sets
    // (23*2153 + 25*2290 ~= 106k kg) must NOT be included.
    expect(body.totalVolumeKg).toBe(950);
  });
});

describe('GET /reports/calendar primaryMuscles', () => {
  // March 2026: no other test in this file uses it.
  let nextEx = 0;
  /** Insert a strength exercise with the given raw primary_muscles text (null = SQL NULL). */
  function exercise(muscles: string | null): number {
    return Number(sqlite.prepare('INSERT INTO exercises (name, primary_muscles) VALUES (?, ?)').run(`Calendar Lift ${++nextEx}`, muscles).lastInsertRowid);
  }
  /** One workout on `date` doing each exercise for `working` working sets and one warm-up set. */
  function workout(date: string, exerciseIds: number[], working = 2): number {
    const wid = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run(date).lastInsertRowid);
    for (const eid of exerciseIds) {
      const weId = Number(sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id) VALUES (?, ?)').run(wid, eid).lastInsertRowid);
      for (let i = 0; i < working; i++) sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed) VALUES (?, 8, 50, 0, 1)').run(weId);
      sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed) VALUES (?, 8, 20, 1, 1)').run(weId);
    }
    return wid;
  }
  async function day(date: string): Promise<{ date: string; workoutCount: number; totalSets: number; primaryMuscles: string[] }> {
    const res = await app.inject({ method: 'GET', url: '/reports/calendar?year=2026&month=3' });
    expect(res.statusCode).toBe(200);
    const days = res.json().days.filter((d: { date: string }) => d.date === date);
    expect(days).toHaveLength(1);
    return { ...days[0], primaryMuscles: [...days[0].primaryMuscles].sort() };
  }

  it('keeps both muscles of a multi-muscle exercise', async () => {
    workout('2026-03-02', [exercise('["chest","triceps"]')]);
    const d = await day('2026-03-02');
    expect(d.primaryMuscles).toEqual(['chest', 'triceps']);
    expect(d).toMatchObject({ workoutCount: 1, totalSets: 2 });
  });

  it('merges multi- and single-muscle exercises without duplicates', async () => {
    workout('2026-03-03', [exercise('["chest","triceps"]'), exercise('["back"]')]);
    const d = await day('2026-03-03');
    expect(d.primaryMuscles).toEqual(['back', 'chest', 'triceps']);
    expect(d).toMatchObject({ workoutCount: 1, totalSets: 4 });
  });

  it('lists a shared muscle once', async () => {
    workout('2026-03-04', [exercise('["chest","triceps"]'), exercise('["chest","shoulders"]')]);
    expect((await day('2026-03-04')).primaryMuscles).toEqual(['chest', 'shoulders', 'triceps']);
  });

  it('still works for single-muscle exercises only', async () => {
    workout('2026-03-05', [exercise('["back"]'), exercise('["quads"]')]);
    const d = await day('2026-03-05');
    expect(d.primaryMuscles).toEqual(['back', 'quads']);
    expect(d).toMatchObject({ workoutCount: 1, totalSets: 4 });
  });

  it('ignores empty, NULL and malformed muscle data on the same day', async () => {
    workout('2026-03-06', [exercise('["back"]'), exercise('[]'), exercise(null), exercise('{bad')]);
    expect((await day('2026-03-06')).primaryMuscles).toEqual(['back']);
  });

  it('two workouts on one date make one entry with merged muscles', async () => {
    workout('2026-03-09', [exercise('["chest","triceps"]')]);
    workout('2026-03-09', [exercise('["back"]')]);
    const d = await day('2026-03-09');
    expect(d.primaryMuscles).toEqual(['back', 'chest', 'triceps']);
    expect(d).toMatchObject({ workoutCount: 2, totalSets: 4 });
  });
});

describe('GET /reports/muscle-distribution', () => {
  // Every other fixture in this file is dated months ago, outside the 30-day window.
  const created: number[] = [];
  /** A workout dated today doing one exercise, with `ticked` performed and `unticked` planned working sets plus `warmups` ticked warm-ups. */
  function workout(exerciseName: string, { ticked = 0, unticked = 0, warmups = 0 } = {}): void {
    const ex = sqlite.prepare('SELECT id FROM exercises WHERE name = ?').get(exerciseName) as { id: number } | undefined;
    const eid = ex?.id ?? Number(sqlite.prepare('INSERT INTO exercises (name) VALUES (?)').run(exerciseName).lastInsertRowid);
    const wid = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run(localDate()).lastInsertRowid);
    created.push(wid);
    const weId = Number(sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id) VALUES (?, ?)').run(wid, eid).lastInsertRowid);
    const addSet = (warm: number, done: number) =>
      sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed) VALUES (?, 8, 50, ?, ?)').run(weId, warm, done);
    for (let i = 0; i < ticked; i++) addSet(0, 1);
    for (let i = 0; i < unticked; i++) addSet(0, 0);
    for (let i = 0; i < warmups; i++) addSet(1, 1);
  }
  afterEach(() => {
    for (const wid of created.splice(0)) {
      sqlite.prepare('DELETE FROM sets WHERE workout_exercise_id IN (SELECT id FROM workout_exercises WHERE workout_id = ?)').run(wid);
      sqlite.prepare('DELETE FROM workout_exercises WHERE workout_id = ?').run(wid);
      sqlite.prepare('DELETE FROM workouts WHERE id = ?').run(wid);
    }
  });

  it('is empty when the only sets in the window are unticked', async () => {
    workout('Barbell Bench Press', { unticked: 3 });
    expect(await getJson('/reports/muscle-distribution')).toEqual({ muscles: [] });
  });

  it('leaves out a planned exercise next to a performed one', async () => {
    workout('Barbell Bench Press', { ticked: 3 });
    workout('Barbell Squat', { unticked: 3 });
    const { muscles } = await getJson('/reports/muscle-distribution');
    // Only what the bench press works, each with its 3 performed sets; no leg muscles.
    expect(muscles.map((m: { name: string }) => m.name).sort()).toEqual([...getMusclesForExercise('Barbell Bench Press')].sort());
    expect(muscles.every((m: { sets: number }) => m.sets === 3)).toBe(true);
    expect(muscles.map((m: { name: string }) => m.name)).toContain('chest');
  });

  it('drops an exercise with only warm-up sets', async () => {
    workout('Barbell Bench Press', { warmups: 2 });
    expect(await getJson('/reports/muscle-distribution')).toEqual({ muscles: [] });
  });
});
