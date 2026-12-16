// A volume challenge counts an assisted set (negative weight_kg) as 0 (spec 57).
// Schema comes from migrate.ts on a throwaway DATABASE_PATH.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-assisted-vol-${randomUUID()}.db`);
let app: FastifyInstance;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const { sqlite } = await import('../db.js');
  const { localDate } = await import('../lib/dates.js');
  const today = localDate();
  sqlite.prepare(
    `INSERT INTO challenges (month, type, description, target_value, unit)
     VALUES (?, 'volume', 'Lift 1,000 lbs', 1000, 'lbs')`,
  ).run(today.slice(0, 7));
  sqlite.exec(`INSERT INTO exercises (id, name) VALUES (9501, 'Assisted Test Pull-Up')`);
  sqlite.prepare('INSERT INTO workouts (id, date) VALUES (9501, ?)').run(today);
  sqlite.exec(`INSERT INTO workout_exercises (id, workout_id, exercise_id, display_order) VALUES (9501, 9501, 9501, 0)`);
  for (let i = 0; i < 3; i++) {
    sqlite.exec(
      `INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed) VALUES (9501, 8, -18, 0, 1)`,
    );
  }
  const { challengeRoutes } = await import('./challenges.js');
  app = Fastify();
  await app.register(challengeRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('volume challenge progress', () => {
  it('assisted sets only: currentValue is 0, not negative', async () => {
    const res = await app.inject({ method: 'GET', url: '/challenges/current' });
    expect(res.statusCode).toBe(200);
    expect(res.json().challenge.currentValue).toBe(0);
  });
});
