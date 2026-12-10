// A date already in the database (or in a query string) that is not a real
// calendar day must never turn a read into a 500. The write routes now refuse
// such dates, but rows written before that, or by an import, can still hold
// them: "2025-01-32" has the YYYY-MM-DD shape and is not a day.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH. All data is made up.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-bad-dates-${randomUUID()}.db`);
const BAD_DATES = ['2025-01-32', '2026-13-01', '0000-00-00', '9999-99-99', '', 'tomorrow', '2026-02-16T03:00:00.000Z'];

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  const exId = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Bad Date Test Squat')").run().lastInsertRowid);
  const { localDate, addDays } = await import('../lib/dates.js');
  // Good rows around today, so the streak and trend code has something to walk.
  const dates = [...BAD_DATES, localDate(), addDays(localDate(), -1), addDays(localDate(), -8)];
  for (const date of dates) {
    const w = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run(date).lastInsertRowid);
    const we = Number(sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id) VALUES (?, ?)').run(w, exId).lastInsertRowid);
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, 10, 100, 1)').run(we);
  }
  for (const date of [...new Set(dates)]) {
    sqlite.prepare('INSERT INTO health_snapshots (date, body_weight_kg, calories) VALUES (?, 100, 3000)').run(date);
  }
  sqlite.prepare("INSERT INTO user_goals (cut_start_date, cut_end_date, target_weight_kg) VALUES ('2025-01-32', '2026-13-01', 90)").run();
  const programId = Number(
    sqlite.prepare("INSERT INTO programs (name, cardio_plan) VALUES ('Bad Date Program', '[{\"week\":1,\"sessions\":[20]}]')").run().lastInsertRowid,
  );
  sqlite.prepare("INSERT INTO program_days (program_id, name, day_order) VALUES (?, 'Day 1', 0)").run(programId);
  sqlite.prepare("INSERT INTO active_program (program_id, start_date) VALUES (?, '2025-01-32')").run(programId);

  const { applyErrorHandler } = await import('../lib/http.js');
  app = Fastify();
  applyErrorHandler(app);
  for (const [file, name] of [
    ['./achievements.js', 'achievementRoutes'],
    ['./goals.js', 'goalRoutes'],
    ['./reports.js', 'reportRoutes'],
    ['./recovery.js', 'recoveryRoutes'],
    ['./programs.js', 'programRoutes'],
    ['./challenges.js', 'challengeRoutes'],
    ['./leanout.js', 'leanoutRoutes'],
    ['./reentry.js', 'reentryRoutes'],
    ['./workouts.js', 'workoutRoutes'],
  ] as const) {
    const mod = (await import(file)) as Record<string, (a: FastifyInstance) => Promise<void>>;
    await app.register(mod[name]);
  }
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('reads survive dates that are not real days', () => {
  it.each([
    '/achievements',
    '/goals',
    '/goals/training-mode',
    '/goals/daily-nutrition',
    '/goals/weight-trend',
    '/goals/weight-trend?since=2025-01-32',
    '/goals/weight-trend?since=garbage',
    '/goals/weekly-progress',
    '/weekly-goals',
    '/training-load',
    '/deload-check',
    '/recovery-summary',
    '/reports/summary',
    '/reports/frequency',
    '/reports/volume',
    '/reports/calendar',
    '/reports/volume-heatmap',
    '/reports/health-trends',
    '/reports/personal-records',
    '/programs/active',
    '/challenges/current',
    '/leanout-status',
    '/reentry',
    '/workouts',
    '/workouts/export',
  ])('GET %s is not a 500', async (url) => {
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode, res.body.slice(0, 300)).toBeLessThan(500);
  });

  it('the streak ignores the bad rows and still counts the real weeks', async () => {
    const res = await app.inject({ method: 'GET', url: '/achievements' });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBeGreaterThan(0);
  });
});
