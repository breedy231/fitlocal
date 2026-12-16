// A negative weight_kg is valid: it is how an assisted lift (assisted pull-up,
// assisted dip) is logged (Brendan, 2026-12-13). This file pins which set write
// paths accept one today. It changes no behaviour. Tests named "(surprising)"
// pin a result that looks wrong for an assisted lift; each has a line in
// NIGHT_TODOS.md. Schema comes from migrate.ts on a throwaway DATABASE_PATH.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-negw-writes-${randomUUID()}.db`);
let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;

const EX_ID = 9101;
const weightOf = (setId: number) =>
  (sqlite.prepare('SELECT weight_kg FROM sets WHERE id = ?').get(setId) as { weight_kg: number }).weight_kg;

function newWorkoutExercise(): { workoutId: number; weId: number } {
  const workoutId = (sqlite.prepare("INSERT INTO workouts (date) VALUES ('2026-12-01') RETURNING id").get() as { id: number }).id;
  const weId = (
    sqlite
      .prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0) RETURNING id')
      .get(workoutId, EX_ID) as { id: number }
  ).id;
  return { workoutId, weId };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  sqlite.prepare("INSERT INTO exercises (id, name) VALUES (?, 'Neg Test Assisted Lat Pulldown')").run(EX_ID);
  const { applyErrorHandler } = await import('../lib/http.js');
  const { workoutRoutes } = await import('./workouts.js');
  const { setRoutes } = await import('./sets.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(workoutRoutes);
  await app.register(setRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('negative set weight: write paths that accept it', () => {
  it('POST /sets stores -18 kg x 8', async () => {
    const { weId } = newWorkoutExercise();
    const res = await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: weId, reps: 8, weightKg: -18 } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ reps: 8, weightKg: -18 });
    expect(weightOf(res.json().id)).toBe(-18);
  });

  it('PATCH /sets/:id and PUT /sets/:id change a weight to a negative one', async () => {
    const { weId } = newWorkoutExercise();
    const created = await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: weId, reps: 8, weightKg: 20 } });
    const id = created.json().id as number;
    const patched = await app.inject({ method: 'PATCH', url: `/sets/${id}`, payload: { weightKg: -14 } });
    expect(patched.statusCode).toBe(200);
    expect(weightOf(id)).toBe(-14);
    const put = await app.inject({ method: 'PUT', url: `/sets/${id}`, payload: { weightKg: -9 } });
    expect(put.statusCode).toBe(200);
    expect(weightOf(id)).toBe(-9);
  });

  it('POST /workouts/start stores a negative working set', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/workouts/start',
      payload: { date: '2026-12-01', exercises: [{ exerciseId: EX_ID, displayOrder: 0, sets: [{ reps: 8, weightKg: -18 }] }] },
    });
    expect(res.statusCode).toBe(201);
    const row = sqlite
      .prepare(
        `SELECT s.weight_kg FROM sets s JOIN workout_exercises we ON we.id = s.workout_exercise_id WHERE we.workout_id = ?`,
      )
      .get(res.json().id) as { weight_kg: number };
    expect(row.weight_kg).toBe(-18);
  });

  it('POST /workouts/:id/exercises stores negative planned sets', async () => {
    const { workoutId } = newWorkoutExercise();
    const res = await app.inject({
      method: 'POST',
      url: `/workouts/${workoutId}/exercises`,
      payload: { exerciseId: EX_ID, sets: [{ reps: 8, weightKg: -18 }, { reps: 8, weightKg: -14 }] },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().sets.map((s: { weightKg: number }) => s.weightKg)).toEqual([-18, -14]);
  });

  it('POST /workout-exercises/:id/sets stores a negative weight', async () => {
    const { weId } = newWorkoutExercise();
    const res = await app.inject({ method: 'POST', url: `/workout-exercises/${weId}/sets`, payload: { reps: 8, weightKg: -9 } });
    expect(res.statusCode).toBe(201);
    expect(weightOf(res.json().id)).toBe(-9);
  });
});

describe('negative set weight: back-log accepts it too', () => {
  it('POST /workouts/backlog stores -18 kg as a completed set', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/workouts/backlog',
      payload: {
        date: '2026-12-01',
        clientKey: 'negative-weight-1',
        exercises: [{ exerciseId: EX_ID, sets: [{ reps: 8, weightKg: -18 }] }],
      },
    });
    expect(res.statusCode).toBe(201);
    const set = sqlite
      .prepare('SELECT s.weight_kg, s.completed FROM sets s JOIN workout_exercises we ON we.id = s.workout_exercise_id WHERE we.workout_id = ?')
      .get(res.json().id) as { weight_kg: number; completed: number };
    expect(set).toEqual({ weight_kg: -18, completed: 1 });
  });

  it('POST /workouts/backlog accepts 0 kg (the boundary)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/workouts/backlog',
      payload: {
        date: '2026-12-01',
        clientKey: 'negative-weight-2',
        exercises: [{ exerciseId: EX_ID, sets: [{ reps: 8, weightKg: 0 }] }],
      },
    });
    expect(res.statusCode).toBe(201);
  });
});
