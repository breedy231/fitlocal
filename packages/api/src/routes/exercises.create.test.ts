// POST /exercises with a name that already exists returns the stored row (200)
// instead of a constraint error (spec 88), so a program or routine day with an
// unknown exercise can always start.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH (CLAUDE.md), never
// the dev or production DB.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-exercises-create-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;

const countNamed = (name: string) =>
  (sqlite.prepare('SELECT COUNT(*) AS n FROM exercises WHERE name = ?').get(name) as { n: number }).n;
const create = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/exercises', payload });

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  const { applyErrorHandler } = await import('../lib/http.js');
  const { exerciseRoutes } = await import('./exercises.js');
  const { workoutRoutes } = await import('./workouts.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(exerciseRoutes);
  await app.register(workoutRoutes);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  sqlite.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TMP_DB + suffix, { force: true });
});

describe('POST /exercises', () => {
  it('a new name is 201; the same name again is 200 with the same id and one row', async () => {
    const first = await create({ name: 'Test Unmatched Move' });
    expect(first.statusCode).toBe(201);
    const second = await create({ name: 'Test Unmatched Move' });
    expect(second.statusCode).toBe(200);
    expect(second.json().id).toBe(first.json().id);
    expect(countNamed('Test Unmatched Move')).toBe(1);
  });

  it('a second POST with other muscles returns the stored row unchanged', async () => {
    const first = await create({ name: 'Zork Lift', primaryMuscles: ['chest'], equipment: ['barbell'] });
    expect(first.statusCode).toBe(201);
    const second = await create({ name: 'Zork Lift', primaryMuscles: ['back'], equipment: ['cable'], movementType: 'pull' });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
    const stored = await app.inject({ method: 'GET', url: `/exercises/${first.json().id}` });
    expect(stored.json()).toEqual(first.json());
  });

  it('a name that differs only in case is a new row', async () => {
    const lower = await create({ name: 'case probe' });
    const upper = await create({ name: 'Case Probe' });
    expect(lower.statusCode).toBe(201);
    expect(upper.statusCode).toBe(201);
    expect(upper.json().id).not.toBe(lower.json().id);
  });

  it('a name with extra whitespace is a new row (no trimming)', async () => {
    const plain = await create({ name: 'Space Probe' });
    const padded = await create({ name: 'Space Probe ' });
    expect(plain.statusCode).toBe(201);
    expect(padded.statusCode).toBe(201);
  });
});

describe('PUT /exercises/:id', () => {
  it('renaming to another exercise\'s name is still an error and changes nothing', async () => {
    const a = (await create({ name: 'Rename Source' })).json();
    const b = (await create({ name: 'Rename Target' })).json();
    const res = await app.inject({ method: 'PUT', url: `/exercises/${a.id}`, payload: { name: 'Rename Target' } });
    expect(res.statusCode).toBe(409);
    const after = (await app.inject({ method: 'GET', url: `/exercises/${a.id}` })).json();
    expect(after.name).toBe('Rename Source');
    expect(countNamed('Rename Target')).toBe(1);
    expect((await app.inject({ method: 'GET', url: `/exercises/${b.id}` })).json().name).toBe('Rename Target');
  });
});

describe('POST /workouts/start with a repeated exerciseId', () => {
  it('is 201 with two exercises', async () => {
    const id = (await create({ name: 'Zork Lift Twice' })).json().id as number;
    const again = (await create({ name: 'Zork Lift Twice' })).json().id as number;
    expect(again).toBe(id);
    const res = await app.inject({
      method: 'POST',
      url: '/workouts/start',
      payload: {
        date: '2026-12-01',
        exercises: [
          { exerciseId: id, displayOrder: 0, sets: [{ reps: 8, weightKg: 20 }] },
          { exerciseId: id, displayOrder: 1, sets: [{ reps: 8, weightKg: 20 }] },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
    const n = (sqlite.prepare('SELECT COUNT(*) AS n FROM workout_exercises WHERE workout_id = ?').get(res.json().id) as { n: number }).n;
    expect(n).toBe(2);
  });
});
