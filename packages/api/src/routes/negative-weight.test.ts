// What the read side (volume, e1RM, PRs, report totals) does with a negative
// weight_kg, the way an assisted lift is logged (Brendan, 2026-12-13). Pins
// today's results. Volume counts an assisted set as 0 (spec 57); personal
// records and PR weight treat less assistance as better (spec 58). Assisted
// sets are left out of e1RM, training load and the lean-out lift retention on
// purpose (spec 59).
// Schema comes from migrate.ts on a throwaway DATABASE_PATH.
//
// History: an assisted lat pulldown (and an assisted pull-up) over three weeks,
// 3 x 8 at -18, -14 and -9 kg (less assistance each week), plus one bench set
// of 5 x 100 kg in the last workout.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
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
  it('an assisted lift has no e1RM: epley1RM is 0 for a negative weight', async () => {
    const { epley1RM } = await import('../lib/strength.js');
    expect(epley1RM(-18, 8)).toBe(0);
    expect(epley1RM(-18, 1)).toBe(0);
  });

  it('an assisted lift has no e1RM: the e1RM history route has no points for it', async () => {
    const body = await getJson('/reports/exercise-1rm-history?exerciseId=9101');
    expect(body.dataPoints).toEqual([]);
  });

  it('an assisted lift has no e1RM: the exercise-progression series reports 0 for every session', async () => {
    const body = await getJson('/reports/exercise-progression?exerciseId=9101');
    expect(body.dataPoints.map((p: { estimated1RmKg: number }) => p.estimated1RmKg)).toEqual([0, 0, 0]);
  });
});

describe('negative set weight: session volume', () => {
  it('exercise-progression: an assisted set counts 0 volume; maxWeight is still the negative weight', async () => {
    const body = await getJson('/reports/exercise-progression?exerciseId=9101');
    expect(body.dataPoints.map((p: { date: string }) => p.date)).toEqual(dates);
    expect(body.dataPoints.map((p: { sessionVolume: number }) => p.sessionVolume)).toEqual([0, 0, 0]);
    expect(body.dataPoints.map((p: { maxWeight: number }) => p.maxWeight)).toEqual([-18, -14, -9]);
  });

  it('the batch route matches the single-exercise route', async () => {
    const single = await getJson('/reports/exercise-progression?exerciseId=9101');
    const batch = await getJson('/reports/exercise-progression-batch?exerciseIds=9101');
    expect(batch.results[0].dataPoints).toEqual(single.dataPoints);
  });

  it('/reports/volume: assisted sets count 0, so they never reduce a workout total', async () => {
    // Last workout: 3 x 8 x -9 (lat pulldown) + 3 x 8 x -9 (pull-up) + 5 x 100 (bench)
    // = 0 + 0 + 500.
    const { workouts } = await getJson('/reports/volume');
    expect(workouts.map((w: { totalVolume: number }) => w.totalVolume)).toEqual([0, 0, 500]);
  });

  it('/reports/summary total volume counts only the bench set', async () => {
    const body = await getJson('/reports/summary');
    expect(body.totalVolumeKg).toBe(500);
  });
});

describe('negative set weight: /deload-check', () => {
  // The deload check leaves out the current week (spec 78), and the last workout
  // is "yesterday", which is in the current week on every day but Monday. Read it
  // from next Monday at noon in Chicago, when all three weeks are finished.
  beforeEach(async () => {
    const { addDays, localDate, mondayOf } = await import('../lib/dates.js');
    const nextMonday = addDays(mondayOf(localDate()), 7);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${nextMonday}T18:00:00Z`));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('/deload-check weekly volumes count assisted sets as 0', async () => {
    const body = await getJson('/deload-check');
    expect(body.weeklyVolumes.map((w: { volume: number }) => w.volume)).toEqual([0, 0, 500]);
  });

  it('/deload-check reads 0 -> 0 -> 500 as one week of growth, not two', async () => {
    const body = await getJson('/deload-check');
    expect(body.consecutiveWeeks).toBe(1);
    expect(body.suggest).toBe(false);
  });
});

describe('negative set weight: training load', () => {
  it('/training-load: assisted sets add nothing, only the bench set counts', async () => {
    // 5 x 100 kg = 500 kg of volume in the last workout; the assisted work adds nothing.
    const body = await getJson('/training-load');
    expect(body).toMatchObject({ currentLoad: 94, baselineLoad: 0 });
  });
});

describe('negative set weight: PRs and weight increases', () => {
  it('/reports/personal-records lists the assisted lifts: -9 kg is their record (less assistance), after the loaded bench', async () => {
    const { records } = await getJson('/reports/personal-records');
    expect(records.map((r: { exerciseName: string }) => r.exerciseName)).toEqual([
      'Neg Test Bench Press',
      'Neg Test Assisted Lat Pulldown',
      'Neg Test Assisted Pull-Up',
    ]);
    expect(records[0]).toMatchObject({ maxWeightKg: 100 });
    for (const r of records.slice(1)) {
      expect(r).toMatchObject({ maxWeightKg: -9, repsAtMax: 8, estimated1RmKg: 0, dateAchieved: dates[2] });
    }
  });

  it('the workout detail gives the assisted lift its best earlier weight as the PR weight (-14 kg, so -9 kg is a PR)', async () => {
    const detail = await getJson('/workouts/9103');
    const byName = new Map<string, { prWeightKg: number | null }>(
      detail.exercises.map((e: { exercise: { name: string }; prWeightKg: number | null }) => [e.exercise.name, e]),
    );
    expect(byName.get('Neg Test Assisted Lat Pulldown')!.prWeightKg).toBe(-14);
    expect(byName.get('Neg Test Assisted Pull-Up')!.prWeightKg).toBe(-14);
  });

  it('a positive lift done only in this workout has no earlier PR weight (the lookup skips the workout itself)', async () => {
    const detail = await getJson('/workouts/9103');
    const bench = detail.exercises.find((e: { exercise: { name: string } }) => e.exercise.name === 'Neg Test Bench Press');
    expect(bench.prWeightKg).toBeNull();
  });
});
