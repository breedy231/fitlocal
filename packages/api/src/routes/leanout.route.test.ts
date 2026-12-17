// GET /leanout-status carries the intake / maintenance estimate (spec 27).
// Schema comes from migrate.ts on a temp DB, like goals.test.ts.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-leanout-${randomUUID()}.db`);
let app: FastifyInstance;
let dbRef: typeof import('../db.js').db;
let localDate: typeof import('../lib/session-window.js').localDate;
let addDays: typeof import('../lib/session-window.js').addDays;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  dbRef = (await import('../db.js')).db;
  ({ localDate, addDays } = await import('../lib/session-window.js'));
  const { leanoutRoutes } = await import('./leanout.js');
  app = Fastify();
  await app.register(leanoutRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

async function status() {
  const res = await app.inject({ method: 'GET', url: '/leanout-status' });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe('GET /leanout-status intake', () => {
  it('with no data: intake is present, with nulls and a reason', async () => {
    const body = await status();
    expect(body.intake).toEqual({
      windowDays: 28, loggedDays: 0, avgLoggedCalories: null, weightChangeLb: null,
      estimatedMaintenance: null, suggestedTargetCalories: null, reason: 'not_enough_logged_days',
    });
  });

  it('28 days logged at 2,500 kcal with flat weight: maintenance 2,500', async () => {
    const today = localDate();
    for (let offset = 1; offset <= 28; offset++) {
      dbRef.run(sql`INSERT INTO health_snapshots (date, calories, body_weight_kg) VALUES (${addDays(today, -offset)}, 2500, 90)`);
    }
    // Today's partial log must not count.
    dbRef.run(sql`INSERT INTO health_snapshots (date, calories, body_weight_kg) VALUES (${today}, 300, 90)`);
    const body = await status();
    expect(body.intake).toMatchObject({
      loggedDays: 28, avgLoggedCalories: 2500, weightChangeLb: 0,
      estimatedMaintenance: 2500, suggestedTargetCalories: 1900, reason: null,
    });
  });
});

describe('GET /leanout-status runsThisWeek (spec 29)', () => {
  it('null while no goal mode is set', async () => {
    expect((await status()).runsThisWeek).toBeNull();
  });

  it('null for a lean-out goal, even with a run logged', async () => {
    dbRef.run(sql`INSERT INTO user_goals (goal_mode) VALUES ('leanout')`);
    expect((await status()).runsThisWeek).toBeNull();
  });

  it('goal cut: counts this week\'s runs (a performed run today counts, an unticked one does not)', async () => {
    dbRef.run(sql`UPDATE user_goals SET goal_mode = 'cut'`);
    expect((await status()).runsThisWeek).toBe(0);
    expect((await status()).goal).toBe('cut');

    const today = localDate();
    dbRef.run(sql`INSERT INTO exercises (name) VALUES ('Running - Treadmill')`);
    dbRef.run(sql`INSERT INTO workouts (date) VALUES (${today})`);
    dbRef.run(sql`INSERT INTO workout_exercises (workout_id, exercise_id, display_order)
                  VALUES ((SELECT MAX(id) FROM workouts), (SELECT id FROM exercises WHERE name = 'Running - Treadmill'), 0)`);
    dbRef.run(sql`INSERT INTO sets (workout_exercise_id, completed) VALUES ((SELECT MAX(id) FROM workout_exercises), 0)`);
    expect((await status()).runsThisWeek).toBe(0);
    dbRef.run(sql`UPDATE sets SET completed = 1`);
    expect((await status()).runsThisWeek).toBe(1);
  });

  it('goal cut that has not started yet: null (the card shows only its start date)', async () => {
    dbRef.run(sql`UPDATE user_goals SET goal_mode_start_date = '2999-01-01'`);
    const body = await status();
    expect(body.goal).toBe('cut');
    expect(body.mode.pending).toEqual({ reason: 'starts_later', startDate: '2999-01-01' });
    expect(body.runsThisWeek).toBeNull();
  });
});

describe('GET /leanout-status lift retention: assisted lifts (spec 59)', () => {
  // An assisted lift (negative weight) has no e1RM, so it never becomes a lift
  // session; a loaded lift with the same session pattern does. (The SQL filter
  // and the zero e1RM both keep it out, so this pins the outcome, not one clause.)
  it('an assisted-only lift adds no lift session; a loaded lift with the same dates does', async () => {
    const today = localDate();
    const addLift = (name: string, kg: number) => {
      dbRef.run(sql`INSERT INTO exercises (name) VALUES (${name})`);
      for (const daysAgo of [20, 3]) {
        dbRef.run(sql`INSERT INTO workouts (date) VALUES (${addDays(today, -daysAgo)})`);
        dbRef.run(sql`INSERT INTO workout_exercises (workout_id, exercise_id, display_order)
                      VALUES ((SELECT MAX(id) FROM workouts), (SELECT id FROM exercises WHERE name = ${name}), 0)`);
        dbRef.run(sql`INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed)
                      VALUES ((SELECT MAX(id) FROM workout_exercises), 8, ${kg}, 0, 1)`);
      }
    };
    addLift('Spec59 Assisted Pull-Up', -18);
    addLift('Spec59 Loaded Row', 60);

    const { lifts } = await status();
    expect(lifts.map((l: { name: string }) => l.name)).toEqual(['Spec59 Loaded Row']);
  });
});
