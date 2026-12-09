// Hermetic regression tests for set completion persistence (#73).
// Finishing a workout PUTs each set with completed:true; before the fix the
// finish loop omitted `completed`, leaving sessions "active" forever to the
// pre-deploy guard. These assert PUT /sets/:id round-trips the flag. We point
// DATABASE_PATH at a throwaway DB BEFORE importing db.js, build the tables,
// then register setRoutes on a Fastify instance and hit them via inject.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import Fastify, { type FastifyInstance } from 'fastify';
import { applyErrorHandler } from '../lib/http.js';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-sets-${randomUUID()}.db`);

let app: FastifyInstance;

// Raw read of the persisted column (0/1), independent of the API response.
function dbCompleted(id: number): number | undefined {
  const ro = new Database(TMP_DB, { readonly: true });
  try {
    const row = ro.prepare('SELECT completed FROM sets WHERE id = ?').get(id) as
      | { completed: number }
      | undefined;
    return row?.completed;
  } finally {
    ro.close();
  }
}

beforeAll(async () => {
  // db.ts opens the singleton at import time, so the file + tables must exist
  // first (with the completed column, matching the migration).
  const seed = new Database(TMP_DB);
  seed.pragma('journal_mode = WAL');
  seed.exec(`
    CREATE TABLE workouts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL, location_profile TEXT, notes TEXT,
      effort_rating INTEGER, started_at TEXT, ended_at TEXT, source TEXT
    );
    CREATE TABLE exercises (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
    CREATE TABLE workout_exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workout_id INTEGER NOT NULL, exercise_id INTEGER NOT NULL,
      display_order INTEGER DEFAULT 0, superset_group INTEGER, swap_reason TEXT
    );
    CREATE TABLE sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT, workout_exercise_id INTEGER NOT NULL,
      reps INTEGER, weight_kg REAL, is_warmup INTEGER DEFAULT 0, rpe REAL,
      multiplier REAL DEFAULT 1.0, duration_seconds INTEGER, distance_meters REAL,
      resistance REAL, completed INTEGER DEFAULT 0,
      external_id TEXT, source TEXT, energy_kcal REAL
    );
  `);
  seed.exec(`INSERT INTO exercises (id, name) VALUES (1, 'Barbell Bench Press');`);
  // A set needs a valid workoutExerciseId to reference.
  seed.exec(`
    INSERT INTO workouts (id, date) VALUES (1, '2026-06-24');
    INSERT INTO workout_exercises (id, workout_id, exercise_id) VALUES (1, 1, 1);
  `);
  seed.close();

  process.env.DATABASE_PATH = TMP_DB;
  await import('../db.js');
  const { setRoutes } = await import('./sets.js');

  app = Fastify();
  applyErrorHandler(app);
  await app.register(setRoutes);
  // Synthetic throwers to exercise the error handler's non-validation paths
  // without DB gymnastics (the test schema declares no FK constraints).
  app.get('/boom-constraint', async () => {
    const err = new Error('FOREIGN KEY constraint failed') as Error & { code: string };
    err.code = 'SQLITE_CONSTRAINT_FOREIGNKEY';
    throw err;
  });
  app.get('/boom-unhandled', async () => {
    throw new Error('secret internal detail');
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('PUT /sets/:id', () => {
  it('persists completed=true (the #73 finish-workout regression)', async () => {
    // A freshly created set defaults to not-completed.
    const postRes = await app.inject({
      method: 'POST', url: '/sets',
      payload: { workoutExerciseId: 1, reps: 5, weightKg: 60 },
    });
    expect(postRes.statusCode).toBe(201);
    const set = postRes.json();
    expect(set.completed).toBe(false);
    expect(dbCompleted(set.id)).toBe(0);

    // finishWorkout()'s PUT payload — completed:true must round-trip.
    const putRes = await app.inject({
      method: 'PUT', url: `/sets/${set.id}`,
      payload: { reps: 5, weightKg: 60, completed: true },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json().completed).toBe(true);
    expect(dbCompleted(set.id)).toBe(1);
  });

  it('flips completed back to false when PUT with completed:false', async () => {
    const postRes = await app.inject({
      method: 'POST', url: '/sets',
      payload: { workoutExerciseId: 1, reps: 5, weightKg: 60, completed: true },
    });
    expect(postRes.statusCode).toBe(201);
    const set = postRes.json();
    expect(dbCompleted(set.id)).toBe(1);

    const putRes = await app.inject({
      method: 'PUT', url: `/sets/${set.id}`,
      payload: { reps: 5, weightKg: 60, completed: false },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json().completed).toBe(false);
    expect(dbCompleted(set.id)).toBe(0);
  });

  it('returns 404 for a non-existent id', async () => {
    const putRes = await app.inject({
      method: 'PUT', url: '/sets/99999',
      payload: { completed: true },
    });
    expect(putRes.statusCode).toBe(404);
    expect(putRes.json()).toEqual({ error: 'Not found' });
  });
});

// Runtime validation + global error handler shapes (#82).
describe('validation & error shapes', () => {
  it('rejects POST /sets without workoutExerciseId as a 400 with details', async () => {
    const res = await app.inject({ method: 'POST', url: '/sets', payload: { reps: 5 } });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error).toBe('Validation failed');
    expect(body.details.join(' ')).toContain('workoutExerciseId');
  });

  it('rejects a wrong-typed field as a 400', async () => {
    const res = await app.inject({
      method: 'POST', url: '/sets',
      payload: { workoutExerciseId: 1, reps: 'not-a-number' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Validation failed');
  });

  it('strips unknown/protected keys instead of mass-assigning them', async () => {
    const postRes = await app.inject({
      method: 'POST', url: '/sets',
      payload: { workoutExerciseId: 1, reps: 3 },
    });
    const set = postRes.json();

    // Attempt to overwrite id / re-parent the set — both must be stripped.
    const putRes = await app.inject({
      method: 'PUT', url: `/sets/${set.id}`,
      payload: { completed: true, id: 424242, workoutExerciseId: 424242 },
    });
    expect(putRes.statusCode).toBe(200);
    const updated = putRes.json();
    expect(updated.id).toBe(set.id);
    expect(updated.workoutExerciseId).toBe(1);
    expect(updated.completed).toBe(true);
  });

  it('rejects an update that strips down to an empty body', async () => {
    const res = await app.inject({
      method: 'PUT', url: '/sets/1',
      payload: { id: 424242 }, // stripped → {} → minProperties fails
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Validation failed');
  });

  it('rejects a non-numeric :id as a 400', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/sets/abc' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Validation failed');
  });

  it('maps SQLITE_CONSTRAINT_* errors to 409', async () => {
    const res = await app.inject({ method: 'GET', url: '/boom-constraint' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'Constraint violation' });
  });

  it('maps unhandled errors to an opaque 500', async () => {
    const res = await app.inject({ method: 'GET', url: '/boom-unhandled' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'Internal server error' });
    expect(res.body).not.toContain('secret internal detail');
  });
});

// The Apple Watch Shortcut writes a cardio set's measured fields (source =
// 'apple_health'). The log page's copy of that set can predate the write, so a
// save from it carries `distanceMeters: null`; that must not erase the distance.
describe('sets measured by Apple Health', () => {
  function seedAppleSet(): number {
    const rw = new Database(TMP_DB);
    try {
      const row = rw
        .prepare(
          `INSERT INTO sets (workout_exercise_id, reps, duration_seconds, distance_meters, completed, source, external_id)
           VALUES (1, 31, 1860, 4200, 1, 'apple_health', ?) RETURNING id`
        )
        .get(randomUUID()) as { id: number };
      return row.id;
    } finally {
      rw.close();
    }
  }
  const dbSet = (id: number) => {
    const ro = new Database(TMP_DB, { readonly: true });
    try {
      return ro.prepare('SELECT reps, distance_meters AS distanceMeters, resistance, completed FROM sets WHERE id = ?').get(id);
    } finally {
      ro.close();
    }
  };

  for (const method of ['PATCH', 'PUT'] as const) {
    it(`${method} with distanceMeters: null keeps the Apple distance and applies the rest`, async () => {
      const id = seedAppleSet();
      const res = await app.inject({ method, url: `/sets/${id}`, payload: { resistance: 4, distanceMeters: null, completed: true } });
      expect(res.statusCode).toBe(200);
      expect(res.json().distanceMeters).toBe(4200);
      expect(dbSet(id)).toEqual({ reps: 31, distanceMeters: 4200, resistance: 4, completed: 1 });
    });
  }

  it('a body of only distanceMeters: null is a no-op that returns the set', async () => {
    const id = seedAppleSet();
    const res = await app.inject({ method: 'PATCH', url: `/sets/${id}`, payload: { distanceMeters: null } });
    expect(res.statusCode).toBe(200);
    expect(res.json().distanceMeters).toBe(4200);
  });

  it('{completed: true} alone (the finish flow for untouched sets) leaves reps and distance alone', async () => {
    const id = seedAppleSet();
    const res = await app.inject({ method: 'PATCH', url: `/sets/${id}`, payload: { completed: true } });
    expect(res.statusCode).toBe(200);
    expect(dbSet(id)).toEqual({ reps: 31, distanceMeters: 4200, resistance: null, completed: 1 });
  });

  // Review follow-up: with null ignored, a wrong Apple distance could never be
  // removed. The history edit page sends clearDistance when the user empties the box.
  it('clearDistance: true clears the Apple distance, on PATCH and PUT, and is not stored as a column', async () => {
    for (const method of ['PATCH', 'PUT'] as const) {
      const id = seedAppleSet();
      const res = await app.inject({ method, url: `/sets/${id}`, payload: { reps: 31, distanceMeters: null, clearDistance: true } });
      expect(res.statusCode).toBe(200);
      expect(res.json().distanceMeters).toBeNull();
      expect(res.json().clearDistance).toBeUndefined();
      expect(dbSet(id)).toEqual({ reps: 31, distanceMeters: null, resistance: null, completed: 1 });
    }
  });

  it('clearDistance alone is enough, and clearDistance: false changes nothing', async () => {
    const id = seedAppleSet();
    const kept = await app.inject({ method: 'PATCH', url: `/sets/${id}`, payload: { distanceMeters: null, clearDistance: false } });
    expect(kept.statusCode).toBe(200);
    expect(kept.json().distanceMeters).toBe(4200);
    const cleared = await app.inject({ method: 'PATCH', url: `/sets/${id}`, payload: { clearDistance: true } });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().distanceMeters).toBeNull();
  });

  it('an explicit new distance still overwrites, and a manual set can still be cleared with null', async () => {
    const id = seedAppleSet();
    const res = await app.inject({ method: 'PATCH', url: `/sets/${id}`, payload: { distanceMeters: 5000 } });
    expect(res.json().distanceMeters).toBe(5000);

    const manual = (await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: 1, reps: 20, distanceMeters: 3000 } })).json();
    const cleared = await app.inject({ method: 'PATCH', url: `/sets/${manual.id}`, payload: { distanceMeters: null } });
    expect(cleared.json().distanceMeters).toBeNull();
  });
});
