// Tests for workout session-window timestamps (#59 follow-up). started_at is
// only stamped for live (today's) workouts so back-logged ones don't create a
// wrong-day HR window; ended_at is bumped server-side on every set write so the
// window closes reliably without depending on the client's flaky keepalive
// PATCH. We point DATABASE_PATH at a throwaway DB BEFORE importing db.js, seed
// the tables, register the routes, and drive them via inject.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-sw-${randomUUID()}.db`);

// Today's local calendar date in the user's tz — must match the helper's logic.
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
const PAST = '2020-01-01';

// A workout logged live three days ago (window: one hour), and one from earlier
// today that ended seven hours ago.
const HOUR = 3_600_000;
const OLD_START = new Date(Date.now() - 72 * HOUR).toISOString();
const OLD_END = new Date(Date.now() - 71 * HOUR).toISOString();
const OLD_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(Date.now() - 72 * HOUR));
// Yesterday's workout: its date is inside the +/-1 day range /hr-samples scans.
const YDAY_START = new Date(Date.now() - 26 * HOUR).toISOString();
const YDAY_END = new Date(Date.now() - 25 * HOUR).toISOString();
const YDAY_DATE = new Date(Date.now() - 24 * HOUR).toISOString().slice(0, 10);
const EARLIER_START = new Date(Date.now() - 8 * HOUR).toISOString();
const EARLIER_END = new Date(Date.now() - 7 * HOUR).toISOString();

let app: FastifyInstance;
let raw: Database.Database;

const workoutRow = (id: number) =>
  raw.prepare('SELECT started_at AS startedAt, ended_at AS endedAt FROM workouts WHERE id = ?').get(id) as
    | { startedAt: string | null; endedAt: string | null }
    | undefined;

beforeAll(async () => {
  const seed = new Database(TMP_DB);
  seed.pragma('journal_mode = WAL');
  seed.exec(`
    CREATE TABLE workouts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL, location_profile TEXT, notes TEXT,
      effort_rating INTEGER, started_at TEXT, ended_at TEXT, source TEXT
    );
    CREATE TABLE exercises (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
    CREATE TABLE workout_exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workout_id INTEGER NOT NULL, exercise_id INTEGER NOT NULL,
      display_order INTEGER NOT NULL DEFAULT 0, superset_group INTEGER, swap_reason TEXT
    );
    CREATE TABLE sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workout_exercise_id INTEGER NOT NULL,
      reps INTEGER, weight_kg REAL, is_warmup INTEGER DEFAULT 0, rpe REAL,
      multiplier REAL DEFAULT 1.0, duration_seconds INTEGER, distance_meters REAL,
      resistance REAL, completed INTEGER DEFAULT 0,
      external_id TEXT, source TEXT, energy_kcal REAL
    );
    CREATE TABLE workout_hr_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT, workout_id INTEGER NOT NULL, t TEXT NOT NULL, bpm INTEGER NOT NULL
    );
    INSERT INTO exercises (id, name) VALUES (1, 'Bench Press');
    -- A live workout (started today) and a back-logged one (no started_at).
    INSERT INTO workouts (id, date, started_at, ended_at) VALUES
      (1, '${TODAY}', '${new Date().toISOString()}', NULL),
      (2, '${PAST}', NULL, NULL);
    INSERT INTO workout_exercises (id, workout_id, exercise_id) VALUES (10, 1, 1), (20, 2, 1);
    -- Workout 3: logged live three days ago, window closed after an hour, with HR.
    -- Workout 4: dated today but finished seven hours ago.
    INSERT INTO workouts (id, date, started_at, ended_at) VALUES
      (3, '${OLD_DATE}', '${OLD_START}', '${OLD_END}'),
      (4, '${TODAY}', '${EARLIER_START}', '${EARLIER_END}');
    INSERT INTO workout_exercises (id, workout_id, exercise_id) VALUES (30, 3, 1), (40, 4, 1);
    INSERT INTO sets (id, workout_exercise_id, reps, weight_kg, completed) VALUES (300, 30, 8, 60, 1), (400, 40, 8, 60, 1);
    -- Workout 5: logged live yesterday, with its real HR samples.
    INSERT INTO workouts (id, date, started_at, ended_at) VALUES (5, '${YDAY_DATE}', '${YDAY_START}', '${YDAY_END}');
    INSERT INTO workout_exercises (id, workout_id, exercise_id) VALUES (50, 5, 1);
    INSERT INTO sets (id, workout_exercise_id, reps, weight_kg, completed) VALUES (500, 50, 8, 60, 1);
    INSERT INTO workout_hr_samples (workout_id, t, bpm) VALUES (5, '${YDAY_START}', 150), (5, '${YDAY_END}', 155);
  `);
  seed.close();

  process.env.DATABASE_PATH = TMP_DB;
  await import('../db.js');
  const { workoutRoutes } = await import('./workouts.js');
  const { setRoutes } = await import('./sets.js');
  const { hrRoutes } = await import('./hr.js');

  app = Fastify();
  await app.register(workoutRoutes);
  await app.register(setRoutes);
  await app.register(hrRoutes);
  await app.ready();

  raw = new Database(TMP_DB, { readonly: true });
});

afterAll(async () => {
  await app?.close();
  raw?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('POST /workouts — started_at guard', () => {
  it("stamps started_at for a workout dated today", async () => {
    const res = await app.inject({ method: 'POST', url: '/workouts', payload: { date: TODAY } });
    expect(res.statusCode).toBe(201);
    expect(res.json().startedAt).toBeTruthy();
  });

  it('leaves started_at null for a back-logged (past-dated) workout', async () => {
    const res = await app.inject({ method: 'POST', url: '/workouts', payload: { date: PAST } });
    expect(res.statusCode).toBe(201);
    expect(res.json().startedAt).toBeNull();
  });
});

describe('set heartbeat — ended_at', () => {
  it('bumps ended_at on a live workout when a set is created', async () => {
    expect(workoutRow(1)?.endedAt).toBeNull();
    const res = await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: 10, reps: 8, weightKg: 60 } });
    expect(res.statusCode).toBe(201);
    expect(workoutRow(1)?.endedAt).toBeTruthy();
  });

  it('extends ended_at on a later set update (PATCH)', async () => {
    const first = workoutRow(1)!.endedAt!;
    const created = await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: 10, reps: 8, weightKg: 60 } });
    const setId = created.json().id;
    await new Promise((r) => setTimeout(r, 5));
    await app.inject({ method: 'PATCH', url: `/sets/${setId}`, payload: { reps: 10 } });
    expect(workoutRow(1)!.endedAt! >= first).toBe(true);
  });

  it('does NOT manufacture a window for a back-logged workout (no started_at)', async () => {
    await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: 20, reps: 8, weightKg: 60 } });
    expect(workoutRow(2)?.endedAt).toBeNull();
  });
});

// Any set write, or backgrounding the app on an old /log/<id>, used to stamp
// ended_at = now on a workout that could be days old. That stretched its HR
// window up to the present, so the next /hr-samples post matched today's
// (resting) samples to it and replaced its real ones.
describe('ended_at only moves for a workout that is live right now', () => {
  const hrOf = (id: number) =>
    raw.prepare('SELECT bpm FROM workout_hr_samples WHERE workout_id = ? ORDER BY t').all(id).map((r) => (r as { bpm: number }).bpm);

  it('a set PATCH on a workout from days ago leaves its window alone', async () => {
    const res = await app.inject({ method: 'PATCH', url: '/sets/300', payload: { reps: 9 } });
    expect(res.statusCode).toBe(200);
    expect(res.json().reps).toBe(9);
    expect(workoutRow(3)?.endedAt).toBe(OLD_END);
  });

  it('a set PUT and a new set on it leave the window alone too', async () => {
    await app.inject({ method: 'PUT', url: '/sets/300', payload: { reps: 8 } });
    await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: 30, reps: 8, weightKg: 60 } });
    expect(workoutRow(3)?.endedAt).toBe(OLD_END);
  });

  it('the page-hidden stamp (PATCH /workouts/:id {endedAt: now}) on an old workout is ignored', async () => {
    const res = await app.inject({ method: 'PATCH', url: '/workouts/3', payload: { endedAt: new Date().toISOString() } });
    expect(res.statusCode).toBe(200);
    expect(res.json().endedAt).toBe(OLD_END);
    expect(workoutRow(3)?.endedAt).toBe(OLD_END);
  });

  it('finishing an old workout late saves the notes but does not stretch the window', async () => {
    const res = await app.inject({ method: 'PUT', url: '/workouts/3', payload: { notes: 'Completed', endedAt: new Date().toISOString() } });
    expect(res.statusCode).toBe(200);
    expect(res.json().notes).toBe('Completed');
    expect(workoutRow(3)?.endedAt).toBe(OLD_END);
  });

  it("editing yesterday's workout does not let today's resting HR replace its samples", async () => {
    await app.inject({ method: 'PATCH', url: '/sets/500', payload: { reps: 9 } });
    await app.inject({ method: 'PATCH', url: '/workouts/5', payload: { endedAt: new Date().toISOString() } });
    expect(workoutRow(5)?.endedAt).toBe(YDAY_END);
    const nowMs = Date.now();
    const samples = [0, 1, 2].map((i) => ({ t: new Date(nowMs - (32 - i) * 60_000).toISOString(), bpm: 58 }));
    await app.inject({ method: 'POST', url: '/hr-samples', payload: { samples } });
    expect(hrOf(5)).toEqual([150, 155]);
  });

  it("a workout dated today that ended hours ago is not re-opened by a set edit or a stamp", async () => {
    await app.inject({ method: 'PATCH', url: '/sets/400', payload: { reps: 9 } });
    expect(workoutRow(4)?.endedAt).toBe(EARLIER_END);
    await app.inject({ method: 'PATCH', url: '/workouts/4', payload: { endedAt: new Date().toISOString() } });
    expect(workoutRow(4)?.endedAt).toBe(EARLIER_END);
  });

  it('the history edit page opts out of the heartbeat even on a live workout (?heartbeat=0)', async () => {
    const created = await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: 10, reps: 8, weightKg: 60 } });
    const before = workoutRow(1)!.endedAt!;
    await new Promise((r) => setTimeout(r, 5));
    const res = await app.inject({ method: 'PATCH', url: `/sets/${created.json().id}?heartbeat=0`, payload: { reps: 12 } });
    expect(res.statusCode).toBe(200);
    expect(res.json().reps).toBe(12);
    expect(workoutRow(1)!.endedAt).toBe(before);
  });

  it('a live workout still takes the page-hidden stamp and the Finish stamp', async () => {
    const stamp = new Date(Date.now() + 1000).toISOString();
    const res = await app.inject({ method: 'PATCH', url: '/workouts/1', payload: { endedAt: stamp } });
    expect(res.json().endedAt).toBe(stamp);
    const finish = new Date(Date.now() + 2000).toISOString();
    await app.inject({ method: 'PUT', url: '/workouts/1', payload: { notes: 'Completed', endedAt: finish } });
    expect(workoutRow(1)?.endedAt).toBe(finish);
  });

  it('a stamp older than the current ended_at never shrinks the window', async () => {
    const current = workoutRow(1)!.endedAt!;
    await app.inject({ method: 'PATCH', url: '/workouts/1', payload: { endedAt: new Date(Date.parse(current) - 60_000).toISOString() } });
    expect(workoutRow(1)?.endedAt).toBe(current);
  });

  it('endedAt sent together with startedAt is an explicit window edit and is applied as sent', async () => {
    const res = await app.inject({ method: 'PATCH', url: '/workouts/3', payload: { startedAt: OLD_START, endedAt: OLD_END } });
    expect(res.statusCode).toBe(200);
    expect(workoutRow(3)).toEqual({ startedAt: OLD_START, endedAt: OLD_END });
  });
});

describe('canExtendWindow', () => {
  const at = (iso: string) => new Date(iso);
  const check = async (w: { date: string; startedAt: string | null; endedAt: string | null }, iso: string) =>
    (await import('../lib/session-window.js')).canExtendWindow(w, at(iso));

  it("uses the America/Chicago date: 01:30 UTC on the 11th is still the 10th's workout", async () => {
    const w = { date: '2026-03-10', startedAt: '2026-03-11T00:40:00.000Z', endedAt: '2026-03-11T01:20:00.000Z' };
    expect(await check(w, '2026-03-11T01:30:00.000Z')).toBe(true);
    // The same instant against a workout dated the 11th (the UTC date) is not a match.
    expect(await check({ ...w, date: '2026-03-11' }, '2026-03-11T01:30:00.000Z')).toBe(false);
  });

  it('allows up to 3 hours since the last activity, and no more', async () => {
    const w = { date: '2026-03-10', startedAt: '2026-03-10T15:00:00.000Z', endedAt: '2026-03-10T16:00:00.000Z' };
    expect(await check(w, '2026-03-10T19:00:00.000Z')).toBe(true);
    expect(await check(w, '2026-03-10T19:00:01.000Z')).toBe(false);
    expect(await check({ ...w, endedAt: null }, '2026-03-10T17:59:00.000Z')).toBe(true);
    expect(await check({ ...w, endedAt: null }, '2026-03-10T18:30:00.000Z')).toBe(false);
  });

  it('never moves backwards, and never opens a window for a workout without started_at', async () => {
    const w = { date: '2026-03-10', startedAt: '2026-03-10T15:00:00.000Z', endedAt: '2026-03-10T16:00:00.000Z' };
    expect(await check(w, '2026-03-10T15:30:00.000Z')).toBe(false);
    expect(await check({ date: '2026-03-10', startedAt: null, endedAt: null }, '2026-03-10T15:30:00.000Z')).toBe(false);
    expect(await check(w, 'not a date')).toBe(false);
  });
});
