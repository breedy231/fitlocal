// What the read side (volume, e1RM, PRs, report totals) does with a negative
// weight_kg, the way an assisted lift is logged (Brendan, 2026-12-13). Pins
// today's results and changes no behaviour. Tests named "(surprising)" pin a
// result that looks wrong for an assisted lift; each has a line in
// NIGHT_TODOS.md. Schema comes from migrate.ts on a throwaway DATABASE_PATH.
//
// History: an assisted lat pulldown (and an assisted pull-up) over three weeks,
// 3 x 8 at -18, -14 and -9 kg (less assistance each week), plus one bench set
// of 5 x 100 kg in the last workout.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-negw-${randomUUID()}.db`);
let app: FastifyInstance;
let dates: [string, string, string];

const getJson = async (url: string) => {
  const res = await app.inject({ method: 'GET', url });
  expect(res.statusCode).toBe(200);
  return res.json();
};

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const { sqlite } = await import('../db.js');
  const { addDays, localDate } = await import('../lib/dates.js');
  const today = localDate();
  dates = [addDays(today, -15), addDays(today, -8), addDays(today, -1)];
  sqlite.exec(`
    INSERT INTO exercises (id, name) VALUES
      (9101, 'Neg Test Assisted Lat Pulldown'),
      (9102, 'Neg Test Bench Press'),
      (9103, 'Neg Test Assisted Pull-Up');
  `);
  const addSets = (weId: number, reps: number, kg: number, n: number) => {
    for (let i = 0; i < n; i++) {
      sqlite
        .prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed) VALUES (?, ?, ?, 0, 1)')
        .run(weId, reps, kg);
    }
  };
  const weights = [-18, -14, -9];
  weights.forEach((kg, i) => {
    const workoutId = 9101 + i;
    sqlite.prepare('INSERT INTO workouts (id, date) VALUES (?, ?)').run(workoutId, dates[i]);
    sqlite
      .prepare('INSERT INTO workout_exercises (id, workout_id, exercise_id, display_order) VALUES (?, ?, 9101, 0)')
      .run(9101 + i, workoutId);
    sqlite
      .prepare('INSERT INTO workout_exercises (id, workout_id, exercise_id, display_order) VALUES (?, ?, 9103, 1)')
      .run(9201 + i, workoutId);
    addSets(9101 + i, 8, kg, 3);
    addSets(9201 + i, 8, kg, 3);
  });
  sqlite.prepare('INSERT INTO workout_exercises (id, workout_id, exercise_id, display_order) VALUES (9300, 9103, 9102, 2)').run();
  addSets(9300, 5, 100, 1);

  const { reportRoutes } = await import('./reports.js');
  const { recoveryRoutes } = await import('./recovery.js');
  const { workoutRoutes } = await import('./workouts.js');
  app = Fastify();
  await app.register(reportRoutes);
  await app.register(recoveryRoutes);
  await app.register(workoutRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('negative set weight: e1RM', () => {
  it('epley1RM is 0 for a negative weight, so an assisted lift has no e1RM (surprising)', async () => {
    const { epley1RM } = await import('../lib/strength.js');
    expect(epley1RM(-18, 8)).toBe(0);
    expect(epley1RM(-18, 1)).toBe(0);
  });

  it('the SQL e1RM agrees: the e1RM history route has no points for the assisted lift (surprising)', async () => {
    const body = await getJson('/reports/exercise-1rm-history?exerciseId=9101');
    expect(body.dataPoints).toEqual([]);
  });

  it('the exercise-progression series reports e1RM 0 for every session (surprising)', async () => {
    const body = await getJson('/reports/exercise-progression?exerciseId=9101');
    expect(body.dataPoints.map((p: { estimated1RmKg: number }) => p.estimated1RmKg)).toEqual([0, 0, 0]);
  });
});

describe('negative set weight: session volume', () => {
  it('exercise-progression: session volume is reps x weight, so it is negative (surprising); maxWeight is the negative weight', async () => {
    const body = await getJson('/reports/exercise-progression?exerciseId=9101');
    expect(body.dataPoints.map((p: { date: string }) => p.date)).toEqual(dates);
    expect(body.dataPoints.map((p: { sessionVolume: number }) => p.sessionVolume)).toEqual([-432, -336, -216]);
    expect(body.dataPoints.map((p: { maxWeight: number }) => p.maxWeight)).toEqual([-18, -14, -9]);
  });

  it('the batch route matches the single-exercise route', async () => {
    const single = await getJson('/reports/exercise-progression?exerciseId=9101');
    const batch = await getJson('/reports/exercise-progression-batch?exerciseIds=9101');
    expect(batch.results[0].dataPoints).toEqual(single.dataPoints);
  });

  it('/reports/volume: assisted sets subtract from a workout total (surprising)', async () => {
    // Last workout: 3 x 8 x -9 (lat pulldown) + 3 x 8 x -9 (pull-up) + 5 x 100 (bench)
    // = -216 - 216 + 500 = 68, so doing the assisted work made the day's volume smaller.
    const { workouts } = await getJson('/reports/volume');
    expect(workouts.map((w: { totalVolume: number }) => w.totalVolume)).toEqual([-864, -672, 68]);
  });

  it('/reports/summary total volume is negative overall (surprising)', async () => {
    const body = await getJson('/reports/summary');
    expect(body.totalVolumeKg).toBe(-864 - 672 + 68);
  });
});

describe('negative set weight: weekly volume and training load', () => {
  it('/deload-check weekly volumes include the negative weeks (surprising)', async () => {
    const body = await getJson('/deload-check');
    expect(body.weeklyVolumes.map((w: { volume: number }) => w.volume)).toEqual([-864, -672, 68]);
  });

  it('/deload-check counts less assistance as "increasing volume" (surprising)', async () => {
    // -864 -> -672 -> 68 reads as two straight weeks of growth.
    const body = await getJson('/deload-check');
    expect(body.consecutiveWeeks).toBe(2);
    expect(body.suggest).toBe(false);
  });

  it('/training-load ignores sets with weight <= 0: only the bench set counts (surprising)', async () => {
    // 5 x 100 kg = 500 kg of volume in the last workout; the assisted work adds nothing.
    const body = await getJson('/training-load');
    expect(body).toMatchObject({ currentLoad: 94, baselineLoad: 0 });
  });
});

describe('negative set weight: PRs and weight increases', () => {
  it('/reports/personal-records skips the assisted lifts (surprising)', async () => {
    // -9 kg beats -14 kg for the lifter (less assistance), but the query keeps only
    // weight > 0, so neither assisted lift appears here at all.
    const { records } = await getJson('/reports/personal-records');
    expect(records.map((r: { exerciseName: string }) => r.exerciseName)).toEqual(['Neg Test Bench Press']);
  });

  it('the workout detail has no PR weight for the assisted lift, so -9 is not a PR over -14 (surprising)', async () => {
    const detail = await getJson('/workouts/9103');
    const byName = new Map<string, { prWeightKg: number | null }>(
      detail.exercises.map((e: { exercise: { name: string }; prWeightKg: number | null }) => [e.exercise.name, e]),
    );
    expect(byName.get('Neg Test Assisted Lat Pulldown')!.prWeightKg).toBeNull();
    expect(byName.get('Neg Test Assisted Pull-Up')!.prWeightKg).toBeNull();
  });

  it('a positive lift done only in this workout has no earlier PR weight (the lookup skips the workout itself)', async () => {
    const detail = await getJson('/workouts/9103');
    const bench = detail.exercises.find((e: { exercise: { name: string } }) => e.exercise.name === 'Neg Test Bench Press');
    expect(bench.prWeightKg).toBeNull();
  });
});
