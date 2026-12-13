// Set writes reject negative reps (spec 44). Every route that creates or edits a
// set from client JSON: POST /sets, PATCH and PUT /sets/:id, POST /workouts/start,
// POST /workouts/:id/exercises and POST /workout-exercises/:id/sets.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-reps-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let exerciseId: number;
let workoutId: number;
let weId: number;
let setId: number;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  exerciseId = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Reps Test Curl')").run().lastInsertRowid);
  const { applyErrorHandler } = await import('../lib/http.js');
  const { setRoutes } = await import('./sets.js');
  const { workoutRoutes } = await import('./workouts.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(setRoutes);
  await app.register(workoutRoutes);
  await app.ready();
});

beforeEach(() => {
  sqlite.prepare('DELETE FROM workouts').run();
  workoutId = Number(sqlite.prepare("INSERT INTO workouts (date) VALUES ('2099-06-01')").run().lastInsertRowid);
  weId = Number(
    sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)').run(workoutId, exerciseId).lastInsertRowid,
  );
  setId = Number(sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg) VALUES (?, 5, 20)').run(weId).lastInsertRowid);
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const storedReps = () => (sqlite.prepare('SELECT reps FROM sets WHERE id = ?').get(setId) as { reps: number | null }).reps;

interface Path {
  name: string;
  method: 'POST' | 'PATCH' | 'PUT';
  url: () => string;
  body: (reps: unknown) => object;
  /** Table whose row count must not change on a 400 (writes), or null for edits. */
  table: string | null;
  allowsNull: boolean;
}

const PATHS: Path[] = [
  { name: 'POST /sets', method: 'POST', url: () => '/sets', body: (reps) => ({ workoutExerciseId: weId, reps }), table: 'sets', allowsNull: true },
  { name: 'PATCH /sets/:id', method: 'PATCH', url: () => `/sets/${setId}`, body: (reps) => ({ reps }), table: null, allowsNull: true },
  { name: 'PUT /sets/:id', method: 'PUT', url: () => `/sets/${setId}`, body: (reps) => ({ reps }), table: null, allowsNull: true },
  {
    name: 'POST /workouts/start',
    method: 'POST',
    url: () => '/workouts/start',
    body: (reps) => ({ date: '2099-06-02', exercises: [{ exerciseId, displayOrder: 0, sets: [{ reps, weightKg: 10 }] }] }),
    table: 'workouts',
    allowsNull: false, // not nullable in the schema; null is not tested here
  },
  {
    name: 'POST /workouts/:id/exercises',
    method: 'POST',
    url: () => `/workouts/${workoutId}/exercises`,
    body: (reps) => ({ exerciseId, sets: [{ reps, weightKg: 10 }] }),
    table: 'workout_exercises',
    allowsNull: true,
  },
  {
    name: 'POST /workout-exercises/:id/sets',
    method: 'POST',
    url: () => `/workout-exercises/${weId}/sets`,
    body: (reps) => ({ reps }),
    table: 'sets',
    allowsNull: true,
  },
];

describe.each(PATHS)('$name', (p) => {
  const send = (reps: unknown) => app.inject({ method: p.method, url: p.url(), payload: p.body(reps) as object });

  it('rejects reps: -1 with the standard validation body and writes nothing', async () => {
    const before = p.table ? count(p.table) : 0;
    const res = await send(-1);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'Validation failed' });
    expect(res.json().details.join(' ')).toContain('reps');
    if (p.table) expect(count(p.table)).toBe(before);
    else expect(storedReps()).toBe(5);
  });

  it('still rejects fractional reps', async () => {
    const res = await send(2.5);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'Validation failed' });
  });

  it.each([0, 8])('accepts reps: %i', async (reps) => {
    const res = await send(reps);
    expect(res.statusCode).toBeLessThan(300);
    if (!p.table) expect(storedReps()).toBe(reps);
  });

  if (p.allowsNull) {
    it('accepts reps: null', async () => {
      const res = await send(null);
      expect(res.statusCode).toBeLessThan(300);
      if (!p.table) expect(storedReps()).toBeNull();
    });
  }
});
