// Routes in routes/routines.ts beyond create-empty (routines.create.test.ts) and
// export (routines.export.test.ts): list, get with progression enrichment,
// delete, and the input checks on POST /routines (spec 72).
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH (CLAUDE.md), never
// the dev or production DB. All data is made up.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-routines-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  const { applyErrorHandler } = await import('../lib/http.js');
  const { routineRoutes } = await import('./routines.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(routineRoutes);
  await app.ready();
});

beforeEach(() => {
  // workouts cascade to workout_exercises and sets.
  for (const table of ['routines', 'workouts', 'exercises']) {
    sqlite.prepare(`DELETE FROM ${table}`).run();
  }
});

afterAll(async () => {
  await app?.close();
  sqlite.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TMP_DB + suffix, { force: true });
});

const routineCount = () => (sqlite.prepare('SELECT COUNT(*) AS n FROM routines').get() as { n: number }).n;
const create = (text: string, name = 'Test') => app.inject({ method: 'POST', url: '/routines', payload: { name, text } });
const addExercise = (name: string) => Number(sqlite.prepare('INSERT INTO exercises (name) VALUES (?)').run(name).lastInsertRowid);

/** One workout three days ago with one ticked set per entry of `reps` at `weightKg`. */
function logSets(exerciseId: number, reps: number[], weightKg: number) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 3);
  const workoutId = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run(d.toISOString().slice(0, 10)).lastInsertRowid);
  const weId = Number(
    sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)').run(workoutId, exerciseId).lastInsertRowid,
  );
  for (const r of reps) {
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, ?, ?, 1)').run(weId, r, weightKg);
  }
}

describe('GET /routines', () => {
  it('lists created routines', async () => {
    expect(await app.inject({ method: 'GET', url: '/routines' }).then((r) => r.json())).toEqual([]);
    const a = (await create('Zzyzx One', 'Alpha')).json().id;
    const b = (await create('Zzyzx Two', 'Beta')).json().id;
    const list = (await app.inject({ method: 'GET', url: '/routines' })).json() as { id: number; name: string }[];
    expect(list.map((r) => [r.id, r.name]).sort((x, y) => Number(x[0]) - Number(y[0]))).toEqual([[a, 'Alpha'], [b, 'Beta']]);
  });
});

describe('GET /routines/:id', () => {
  it('enriches matched, estimated and unmatched exercises', async () => {
    const withHistory = addExercise('RouteTest Dumbbell Curl');
    logSets(withHistory, [10, 10, 10], 12);
    addExercise('RouteTest Preacher Curl'); // no history of its own, but a related lift has some
    const id = (await create('RouteTest Dumbbell Curl\nRouteTest Preacher Curl\nZzyzx Qwerty Thing')).json().id;

    const res = await app.inject({ method: 'GET', url: `/routines/${id}` });
    expect(res.statusCode).toBe(200);
    const [hist, est, none] = res.json().exercises;

    expect(hist.exerciseId).toBe(withHistory);
    expect(hist.suggestedWeightKg).toBe(12);
    expect(hist.suggestedReps).toEqual(expect.any(Number));
    expect(hist.progression).toBe('hold');
    expect(hist.isEstimate).toBe(false);

    expect(est.exerciseId).not.toBeNull();
    expect(est.exerciseId).not.toBe(withHistory);
    expect(est.suggestedWeightKg).toBeGreaterThan(0);
    expect(est.progression).toBe('hold');
    expect(est.isEstimate).toBe(true);

    expect(none).toMatchObject({
      exerciseName: 'Zzyzx Qwerty Thing',
      exerciseId: null,
      suggestedWeightKg: null,
      suggestedReps: null,
      progression: null,
      isEstimate: true,
    });
  });

  it('404 for an unknown id; 400 for a non-numeric one, including "1abc"', async () => {
    const id = (await create('Zzyzx One')).json().id;
    expect((await app.inject({ method: 'GET', url: `/routines/${id + 100}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/routines/abc' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/routines/${id}abc` })).statusCode).toBe(400);
  });
});

describe('DELETE /routines/:id', () => {
  it('removes the routine with 204, and a second delete is still 204', async () => {
    const id = (await create('Zzyzx One')).json().id;
    expect((await app.inject({ method: 'DELETE', url: `/routines/${id}` })).statusCode).toBe(204);
    expect(routineCount()).toBe(0);
    expect((await app.inject({ method: 'GET', url: `/routines/${id}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/routines/${id}` })).statusCode).toBe(204);
  });
});

describe('POST /routines input checks', () => {
  it.each([
    ['0x10 Squat', '0x10 Squat'],
    ['Squat 21x5', 'Squat 21x5'],
    ['999999x5 Squat', '999999x5 Squat'],
    ['Squat 0x10', 'Squat 0x10'],
  ])('rejects %s with 400 and stores nothing', async (text, line) => {
    const res = await create(text);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe(`Sets must be between 1 and 20: "${line}"`);
    expect(routineCount()).toBe(0);
  });

  it('names the first bad line, even after good ones', async () => {
    const res = await create('3x8 Bench Press\n0x10 Squat\n30x5 Row');
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Sets must be between 1 and 20: "0x10 Squat"');
    expect(routineCount()).toBe(0);
  });

  it.each(['   ', '\t', ' \n '])('rejects a blank name %j with 400 and stores nothing', async (name) => {
    const res = await create('Squat', name);
    expect(res.statusCode).toBe(400);
    expect(routineCount()).toBe(0);
  });

  it('stores the name trimmed', async () => {
    const res = await create('Squat', '  Leg day  ');
    expect(res.statusCode).toBe(201);
    expect(res.json().name).toBe('Leg day');
    expect((sqlite.prepare('SELECT name FROM routines').get() as { name: string }).name).toBe('Leg day');
  });

  it('accepts the bounds 1 and 20 and keeps the parsed sets and reps', async () => {
    const lo = await create('1x10 Squat');
    expect(lo.statusCode).toBe(201);
    expect(lo.json().exercises[0]).toMatchObject({ targetSets: 1, targetReps: '10' });
    const hi = await create('Squat 20x5');
    expect(hi.statusCode).toBe(201);
    expect(hi.json().exercises[0]).toMatchObject({ targetSets: 20, targetReps: '5' });
  });
});
