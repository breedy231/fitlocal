// Spec 58 edge cases for an assisted lift (negative weight_kg) in the weight
// series and the PR queries: a warm-up set must not turn an all-negative
// session's max weight into 0, and a PR still skips weight 0 and warm-up sets.
// Own file, with its own throwaway DB, because negative-weight.test.ts pins the exact
// PR list for its fixed data. Schema comes from migrate.ts on a throwaway DATABASE_PATH.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import { addDays, localDate } from '../lib/dates.js';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-negw-rec-${randomUUID()}.db`);
let app: FastifyInstance;

const getJson = async (url: string) => {
  const res = await app.inject({ method: 'GET', url });
  expect(res.statusCode).toBe(200);
  return res.json();
};

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const { sqlite } = await import('../db.js');
  const today = localDate();
  sqlite.exec(`
    INSERT INTO exercises (id, name) VALUES
      (9301, 'Rec Test Assisted Dip'),
      (9302, 'Rec Test Zero And Warmup Row'),
      (9303, 'Rec Test Mixed Pull-Up');
  `);
  const addSet = (weId: number, reps: number, kg: number, warmup: 0 | 1) =>
    sqlite
      .prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed) VALUES (?, ?, ?, ?, 1)')
      .run(weId, reps, kg, warmup);
  const addWorkout = (id: number, daysAgo: number) =>
    sqlite.prepare('INSERT INTO workouts (id, date) VALUES (?, ?)').run(id, addDays(today, -daysAgo));
  const addWe = (id: number, workoutId: number, exerciseId: number) =>
    sqlite
      .prepare('INSERT INTO workout_exercises (id, workout_id, exercise_id, display_order) VALUES (?, ?, ?, 0)')
      .run(id, workoutId, exerciseId);

  // An older Dip session at the same best weight (-9) but with MORE reps, inserted first so
  // row order favours it. The record must still report the newest date and that session's reps.
  addWorkout(9304, 20);
  addWe(9305, 9304, 9301);
  addSet(9305, 12, -9, 0);

  // Dip: older session at -14 (no warm-up), newest: warm-up at -20 plus three working sets at -9.
  addWorkout(9301, 8);
  addWe(9301, 9301, 9301);
  addSet(9301, 8, -14, 0);
  addWorkout(9302, 1);
  addWe(9302, 9302, 9301);
  addSet(9302, 10, -20, 1);
  for (let i = 0; i < 3; i++) addSet(9302, 8, -9, 0);

  // Row: only weight-0 working sets and a warm-up at -5. No PR.
  addWe(9303, 9302, 9302);
  addSet(9303, 10, 0, 0);
  addSet(9303, 10, -5, 1);

  // Pull-up: a warm-up with only warm-ups logged in the newest session.
  addWe(9304, 9302, 9303);
  addSet(9304, 10, -30, 1);

  const { reportRoutes } = await import('./reports.js');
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

describe('assisted lift: weight series with a warm-up set', () => {
  it('exercise-progression: maxWeight is the working max (-9), not 0, when the session has a warm-up', async () => {
    const body = await getJson('/reports/exercise-progression?exerciseId=9301');
    expect(body.dataPoints.map((p: { maxWeight: number }) => p.maxWeight)).toEqual([-9, -14, -9]);
  });

  it('the batch route agrees', async () => {
    const single = await getJson('/reports/exercise-progression?exerciseId=9301');
    const batch = await getJson('/reports/exercise-progression-batch?exerciseIds=9301');
    expect(batch.results[0].dataPoints).toEqual(single.dataPoints);
  });

  it('a session with only warm-ups still gives maxWeight 0', async () => {
    const body = await getJson('/reports/exercise-progression?exerciseId=9303');
    expect(body.dataPoints.map((p: { maxWeight: number }) => p.maxWeight)).toEqual([0]);
    const batch = await getJson('/reports/exercise-progression-batch?exerciseIds=9303');
    expect(batch.results[0].dataPoints.map((p: { maxWeight: number }) => p.maxWeight)).toEqual([0]);
  });
});

describe('assisted lift: personal records skip weight 0 and warm-up sets', () => {
  it('lists the dip at -9 (the warm-up at -20 is ignored) and omits lifts with only weight 0 or warm-up sets', async () => {
    const { records } = await getJson('/reports/personal-records');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      exerciseName: 'Rec Test Assisted Dip',
      maxWeightKg: -9,
      repsAtMax: 8,
      estimated1RmKg: 0,
      dateAchieved: addDays(localDate(), -1),
    });
  });
});
