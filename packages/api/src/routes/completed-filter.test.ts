// "Unticked sets do not count as performed" (lib/performed-sets.ts), checked in
// every area that reads sets as work done: progression, last performance, PRs,
// volume, reports, recovery, training load, re-entry and the HealthKit export.
// Schema comes from migrate.ts on a throwaway DATABASE_PATH. Values are made up.
//
// Fixture (one strength lift, one cardio machine):
//   PERFORMED  10 days ago: bench 3 x 5 @ 60 kg, all ticked; treadmill 20 min ticked
//   ABANDONED   3 days ago: bench 3 x 5 @ 100 kg, none ticked; treadmill 45 min unticked
//   PLANNED         today: bench 3 x 5 @ 100 kg, none ticked (a workout just generated)
// Nothing from ABANDONED or PLANNED may leak into any number below.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-completed-filter-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let db: typeof import('../db.js').db;
let progression: typeof import('../lib/progression.js');
let recovery: typeof import('../lib/recovery.js');
let reentry: typeof import('./reentry.js');
let dates: typeof import('../lib/dates.js');

let bench: number;
let treadmill: number;
let performedId: number;
let abandonedId: number;
let plannedId: number;
let performedDate: string;
let abandonedDate: string;
let today: string;

const get = async (url: string) => {
  const res = await app.inject({ method: 'GET', url });
  expect(res.statusCode).toBe(200);
  return res.json();
};

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const dbMod = await import('../db.js');
  sqlite = dbMod.sqlite;
  db = dbMod.db;
  progression = await import('../lib/progression.js');
  recovery = await import('../lib/recovery.js');
  reentry = await import('./reentry.js');
  dates = await import('../lib/dates.js');

  today = dates.localDate();
  performedDate = dates.addDays(today, -10);
  abandonedDate = dates.addDays(today, -3);

  const id = (sqlText: string, ...args: unknown[]) => Number(sqlite.prepare(sqlText).run(...args).lastInsertRowid);
  bench = id("INSERT INTO exercises (name, primary_muscles) VALUES ('Barbell Bench Press', '[\"chest\"]')");
  treadmill = id("INSERT INTO exercises (name) VALUES ('Treadmill')");

  const addWorkout = (date: string, lifts: { kg: number; done: number }, cardioMin: number | null, cardioDone = 0) => {
    const w = id('INSERT INTO workouts (date) VALUES (?)', date);
    const we = id('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)', w, bench);
    for (let i = 0; i < 3; i++) {
      id('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, multiplier, completed) VALUES (?, 5, ?, 0, 1.0, ?)', we, lifts.kg, lifts.done);
    }
    if (cardioMin !== null) {
      const cwe = id('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 1)', w, treadmill);
      id('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, multiplier, completed) VALUES (?, ?, 0, 0, 1.0, ?)', cwe, cardioMin, cardioDone);
    }
    return w;
  };
  performedId = addWorkout(performedDate, { kg: 60, done: 1 }, 20, 1);
  abandonedId = addWorkout(abandonedDate, { kg: 100, done: 0 }, 45, 0);
  plannedId = addWorkout(today, { kg: 100, done: 0 }, null);

  const { workoutRoutes } = await import('./workouts.js');
  const { exerciseRoutes } = await import('./exercises.js');
  const { reportRoutes } = await import('./reports.js');
  const { recoveryRoutes } = await import('./recovery.js');
  const { generateRoutes } = await import('./generate.js');
  const { challengeRoutes } = await import('./challenges.js');
  app = Fastify();
  await app.register(workoutRoutes);
  await app.register(exerciseRoutes);
  await app.register(reportRoutes);
  await app.register(recoveryRoutes);
  await app.register(generateRoutes);
  await app.register(challengeRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('progression ignores unticked sets', () => {
  it('bases the next weight on the last PERFORMED session, not the abandoned one', () => {
    const one = progression.computeProgression(bench, 'Barbell Bench Press', db);
    expect(one.weightKg).toBeGreaterThanOrEqual(60);
    expect(one.weightKg).toBeLessThanOrEqual(62.5);
    expect(one.layoffDays).toBeUndefined(); // 10 days since the performed session

    const batch = progression.computeProgressionBatch([{ id: bench, name: 'Barbell Bench Press' }], db).get(bench)!;
    expect(batch.weightKg).toBe(one.weightKg);
    expect(batch.directive).toBe(one.directive);
  });

  it('does not read the abandoned 100 kg as a recent weight increase', () => {
    expect(progression.recentWeightIncreaseIds([bench], db, today).has(bench)).toBe(false);
  });

  it('estimates a new exercise from performed sets only', () => {
    // Same muscle (chest), no history of its own: estimate comes from 60, not 100.
    const estimate = progression.estimateWeightForNewExercise('Barbell Incline Bench Press', db);
    expect(estimate).toBeGreaterThan(0);
    expect(estimate).toBeLessThanOrEqual(60);
  });

  it('a lift whose only history is unticked sets has no history', () => {
    const id = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Never Lifted Barbell Row')").run().lastInsertRowid);
    const we = Number(sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 5)').run(abandonedId, id).lastInsertRowid);
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, 5, 70, 0)').run(we);
    const res = progression.computeProgressionBatch([{ id, name: 'Never Lifted Barbell Row' }], db).get(id)!;
    expect(res.weightKg).not.toBe(70);
    expect(res.directive).toBe('hold');
    sqlite.prepare('DELETE FROM workout_exercises WHERE id = ?').run(we);
  });
});

describe('last performance and PRs ignore unticked sets', () => {
  it('GET /workouts/:id reports last performance and PR from the performed session', async () => {
    const w = await get(`/workouts/${plannedId}`);
    const ex = w.exercises.find((e: { exerciseId: number }) => e.exerciseId === bench);
    expect(ex.lastPerformance.date).toBe(performedDate);
    expect(ex.lastPerformance.sets).toEqual([
      { reps: 5, weightKg: 60 }, { reps: 5, weightKg: 60 }, { reps: 5, weightKg: 60 },
    ]);
    expect(ex.prWeightKg).toBe(60);
  });

  it('GET /exercises/:id/last-performance skips the abandoned workout', async () => {
    const body = await get(`/exercises/${bench}/last-performance?excludeWorkoutId=${plannedId}`);
    expect(body.date).toBe(performedDate);
    expect(body.sets.every((s: { weightKg: number }) => s.weightKg === 60)).toBe(true);
  });

  it('GET /reports/personal-records and benchmarks use performed sets', async () => {
    const { records } = await get('/reports/personal-records');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ exerciseName: 'Barbell Bench Press', maxWeightKg: 60, dateAchieved: performedDate });
    const history = await get(`/reports/exercise-1rm-history?exerciseId=${bench}`);
    expect(history.dataPoints.map((p: { date: string }) => p.date)).toEqual([performedDate]);
  });
});

describe('planned work is still listed', () => {
  it('the live log / history detail returns unticked sets, flagged not completed', async () => {
    const abandoned = await get(`/workouts/${abandonedId}`);
    const sets = abandoned.exercises.flatMap((e: { sets: { completed: boolean }[] }) => e.sets);
    expect(sets).toHaveLength(4);
    expect(sets.every((s: { completed: boolean }) => s.completed === false)).toBe(true);
  });

  it('the history list counts all sets and says how many were performed', async () => {
    const list = await get('/workouts');
    const byId = new Map(list.map((w: { id: number }) => [w.id, w]));
    expect(byId.get(performedId)).toMatchObject({ setCount: 4, completedSetCount: 4 });
    expect(byId.get(abandonedId)).toMatchObject({ setCount: 4, completedSetCount: 0 });
    expect(byId.get(plannedId)).toMatchObject({ setCount: 3, completedSetCount: 0 });
  });
});

describe('volume and reports ignore unticked sets', () => {
  it('summary totals', async () => {
    const s = await get('/reports/summary');
    expect(s.totalWorkouts).toBe(1);
    expect(s.totalWorkingSets).toBe(4); // 3 bench + 1 treadmill
    expect(s.totalVolumeKg).toBe(900); // 3 x 5 x 60; cardio carries no weight
  });

  it('per-workout volume lists only the performed workout', async () => {
    const { workouts } = await get('/reports/volume');
    expect(workouts).toHaveLength(1);
    expect(workouts[0]).toMatchObject({ id: performedId, totalVolume: 900, setCount: 3 }); // strength-only report
  });

  it('exercise progression (single and batch) has one point', async () => {
    const single = await get(`/reports/exercise-progression?exerciseId=${bench}`);
    expect(single.dataPoints).toHaveLength(1);
    expect(single.dataPoints[0]).toMatchObject({ date: performedDate, maxWeight: 60, sessionVolume: 900 });
    const batch = await get(`/reports/exercise-progression-batch?exerciseIds=${bench}`);
    expect(batch.results[0].dataPoints).toHaveLength(1);
    expect(batch.results[0].dataPoints[0].maxWeight).toBe(60);
  });

  it('muscle distribution, heatmap, frequency and calendar count performed sets only', async () => {
    const { muscles } = await get('/reports/muscle-distribution');
    expect(muscles.find((m: { name: string }) => m.name === 'chest').sets).toBe(3);

    const heat = await get('/reports/volume-heatmap?weeks=4');
    const days = new Map<string, Record<string, number>>(
      heat.weeks.flatMap((w: { days: { date: string; muscles: Record<string, number> }[] }) => w.days.map((d) => [d.date, d.muscles])),
    );
    expect(days.get(performedDate)!.chest).toBe(3);
    expect(days.get(abandonedDate)!.chest).toBe(0);
    expect(days.get(today)!.chest).toBe(0);
    // Chest work in the whole grid is the three performed sets and nothing else.
    expect([...days.values()].reduce((n, m) => n + m.chest, 0)).toBe(3);

    const freq = await get('/reports/frequency');
    expect(freq.weeks.reduce((n: number, w: { count: number }) => n + w.count, 0)).toBe(1);

    const [y, m] = abandonedDate.split('-').map(Number);
    const cal = await get(`/reports/calendar?year=${y}&month=${m}`);
    expect(cal.days.map((d: { date: string }) => d.date)).not.toContain(abandonedDate);
  });
});

describe('recovery and load ignore unticked sets', () => {
  it('muscle recovery is the same as if the unticked workouts did not exist', () => {
    const withPlans = recovery.computeAllMuscleRecoveries(db);
    sqlite.exec('SAVEPOINT without_plans');
    try {
      sqlite.prepare('DELETE FROM workouts WHERE id IN (?, ?)').run(abandonedId, plannedId);
      const without = recovery.computeAllMuscleRecoveries(db);
      // Recovery decays with the clock, so the two calls differ by a few ms of decay.
      expect([...withPlans.keys()].sort()).toEqual([...without.keys()].sort());
      for (const [muscle, pct] of without) expect(withPlans.get(muscle)).toBeCloseTo(pct, 4);
      // And the fixture is not vacuous: the performed chest work is visible.
      expect(without.get('chest')).toBeLessThan(1);
    } finally {
      sqlite.exec('ROLLBACK TO without_plans');
      sqlite.exec('RELEASE without_plans');
    }
    // The fixture really is restored.
    expect(sqlite.prepare('SELECT COUNT(*) c FROM workouts').get()).toEqual({ c: 3 });
  });

  it('training load and weekly goals see only the performed volume', async () => {
    const load = await get('/training-load');
    const goals = await get('/weekly-goals');
    sqlite.exec('SAVEPOINT without_plans');
    let loadWithout: unknown;
    let goalsWithout: unknown;
    try {
      sqlite.prepare('DELETE FROM workouts WHERE id IN (?, ?)').run(abandonedId, plannedId);
      loadWithout = await get('/training-load');
      goalsWithout = await get('/weekly-goals');
    } finally {
      sqlite.exec('ROLLBACK TO without_plans');
      sqlite.exec('RELEASE without_plans');
    }
    expect(load).toEqual(loadWithout);
    expect(goals).toEqual(goalsWithout);
  });

  it('re-entry: an abandoned workout is not a training day', () => {
    expect(reentry.strengthWorkoutDates(db)).toEqual([performedDate]);
  });
});

describe('"last performed" ignores unticked sets', () => {
  it('the generator dates a lift from its last performed session, not from a plan', async () => {
    const generator = await import('../lib/generator.js');
    const w = generator.generateFromProgram(
      'push',
      [{ exerciseId: bench, exerciseName: 'Barbell Bench Press', targetSets: 3, targetReps: '5', restSeconds: 90 }],
      db,
    );
    const ex = w.exercises.find((e) => e.id === bench)!;
    // Performed 10 days ago; abandoned 3 days ago; planned today.
    expect(ex.lastPerformedDaysAgo).toBeGreaterThan(9);
    expect(ex.lastPerformedDaysAgo).toBeLessThan(12);
  });

  it('swap alternatives: a lift that was only ever planned reads as never performed', async () => {
    const alt = Number(sqlite.prepare("INSERT INTO exercises (name, primary_muscles) VALUES ('Dumbbell Bench Press', '[\"chest\"]')").run().lastInsertRowid);
    const we = Number(sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 7)').run(abandonedId, alt).lastInsertRowid);
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, 8, 30, 0)').run(we);
    try {
      const body = await get(`/generate-workout/replace?exerciseId=${bench}`);
      const found = body.alternatives.find((a: { id: number }) => a.id === alt);
      expect(found).toBeDefined();
      expect(found.lastPerformedDaysAgo).toBe(999);
    } finally {
      sqlite.prepare('DELETE FROM workout_exercises WHERE id = ?').run(we);
      sqlite.prepare('DELETE FROM exercises WHERE id = ?').run(alt);
    }
  });

  it("the assistant's recent workouts list only workouts with performed sets", async () => {
    const { assembleContext } = await import('../lib/assistant/context.js');
    const lines = assembleContext().split('\n');
    expect(lines.some((l) => l.startsWith(performedDate))).toBe(true);
    expect(lines.some((l) => l.startsWith(abandonedDate))).toBe(false);
    expect(lines.some((l) => l.startsWith(today))).toBe(false);
  });

  it('the monthly challenge needs 4 PERFORMED workouts in 4 weeks, not 4 plans', async () => {
    sqlite.exec('SAVEPOINT plans');
    try {
      for (const daysAgo of [5, 6, 7, 8]) {
        const w = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run(dates.addDays(today, -daysAgo)).lastInsertRowid);
        const we = Number(sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)').run(w, bench).lastInsertRowid);
        sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, 5, 100, 0)').run(we);
      }
      // 7 workouts in the window, 1 performed.
      const body = await get('/challenges/current');
      expect(body).toEqual({ challenge: null, reason: 'Need at least 4 weeks of data' });
    } finally {
      sqlite.exec('ROLLBACK TO plans');
      sqlite.exec('RELEASE plans');
    }
  });
});

describe('HealthKit export ignores unticked sets', () => {
  it('exports only the performed workout, with its real minutes', async () => {
    const rows = await get(`/workouts/export?since=${dates.addDays(today, -30)}`);
    expect(rows).toHaveLength(1);
    // 3 strength sets x 2.5 min + 20 treadmill minutes; the unticked 45 min is not there.
    expect(rows[0]).toMatchObject({ date: performedDate, durationMinutes: 28, exerciseType: 'mixed' });
    expect(await get(`/workouts/export?date=${abandonedDate}`)).toEqual([]);
  });
});

describe('ticking a set makes it count', () => {
  it('a set ticked on the planned workout shows up in the summary', async () => {
    const setId = (sqlite.prepare(
      'SELECT s.id FROM sets s JOIN workout_exercises we ON we.id = s.workout_exercise_id WHERE we.workout_id = ? LIMIT 1',
    ).get(plannedId) as { id: number }).id;
    sqlite.prepare('UPDATE sets SET completed = 1 WHERE id = ?').run(setId);
    try {
      const s = await get('/reports/summary');
      expect(s.totalWorkouts).toBe(2);
      expect(s.totalWorkingSets).toBe(5);
      expect(s.totalVolumeKg).toBe(1400);
    } finally {
      sqlite.prepare('UPDATE sets SET completed = 0 WHERE id = ?').run(setId);
    }
  });
});
