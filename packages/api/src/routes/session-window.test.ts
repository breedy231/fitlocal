// Tests for workout session-window timestamps (#59 follow-up). started_at is
// only stamped for live (today's) workouts so back-logged ones don't create a
// wrong-day HR window; ended_at is bumped server-side on every set write so the
// window closes reliably without depending on the client's flaky keepalive
// PATCH. We point DATABASE_PATH at a throwaway DB BEFORE importing db.js, seed
// the tables, register the routes, and drive them via inject.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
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
let rw: Database.Database;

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
    CREATE TABLE exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, rest_seconds INTEGER, image_url TEXT,
      primary_muscles TEXT, secondary_muscles TEXT, equipment TEXT
    );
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
    CREATE TABLE set_splits (
      id INTEGER PRIMARY KEY AUTOINCREMENT, set_id INTEGER NOT NULL, split_index INTEGER NOT NULL,
      distance_meters REAL NOT NULL, duration_seconds REAL NOT NULL, avg_hr INTEGER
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
  rw = (await import('../db.js')).sqlite;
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

// Review follow-up: the first version of the guard measured a 3-hour gap from
// the last activity for every write, which could freeze a workout that was
// still going. These drive the routes with the clock pinned (Date only).
describe('a live workout is never frozen', () => {
  // 2026-03-10 is a Tuesday; Chicago is UTC-5 (DST began Mar 8).
  const T = (hhmm: string, day = '10') => new Date(`2026-03-${day}T${hhmm}:00-05:00`);
  let nextId = 1000;

  afterEach(() => { vi.useRealTimers(); });
  const at = (d: Date) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(d); };

  /** A workout with one strength exercise holding `open` unticked and `done` ticked sets. */
  function seedWorkout(opts: { date: string; startedAt: Date; endedAt?: Date | null; open?: number; done?: number; stretchOpen?: number }) {
    const id = nextId++;
    rw.prepare('INSERT INTO workouts (id, date, started_at, ended_at) VALUES (?, ?, ?, ?)')
      .run(id, opts.date, opts.startedAt.toISOString(), opts.endedAt ? opts.endedAt.toISOString() : null);
    rw.prepare('INSERT INTO workout_exercises (id, workout_id, exercise_id) VALUES (?, ?, 1)').run(id, id);
    const setIds: number[] = [];
    const addSet = (weId: number, completed: number) =>
      Number(rw.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, 8, 60, ?)').run(weId, completed).lastInsertRowid);
    for (let i = 0; i < (opts.open ?? 0); i++) setIds.push(addSet(id, 0));
    for (let i = 0; i < (opts.done ?? 0); i++) setIds.push(addSet(id, 1));
    if (opts.stretchOpen) {
      rw.prepare("INSERT OR IGNORE INTO exercises (id, name) VALUES (2, 'Hamstring Stretch')").run();
      rw.prepare('INSERT INTO workout_exercises (id, workout_id, exercise_id) VALUES (?, ?, 2)').run(id + 50_000, id);
      for (let i = 0; i < opts.stretchOpen; i++) addSet(id + 50_000, 0);
    }
    return { id, setIds };
  }
  const ended = (id: number) => workoutRow(id)?.endedAt ?? null;
  const tick = (setId: number, query = '') => app.inject({ method: 'PATCH', url: `/sets/${setId}${query}`, payload: { completed: true } });

  // The same reading scripts/check-active-workout.sh makes (line ~121):
  // last seen = endedAt, else startedAt; minutes idle against "now".
  async function idleMinutes(id: number, now: Date): Promise<number> {
    const res = await app.inject({ method: 'GET', url: `/workouts/${id}` });
    expect(res.statusCode, res.body).toBe(200);
    const w = res.json();
    return Math.floor((now.getTime() - Date.parse(w.endedAt ?? w.startedAt)) / 60_000);
  }

  it('A: created at 8:00, first set at 11:30 opens the window, and later sets and Finish extend it', async () => {
    const w = seedWorkout({ date: '2026-03-10', startedAt: T('08:00'), open: 3 });
    at(T('11:30'));
    await tick(w.setIds[0]);
    expect(ended(w.id)).toBe(T('11:30').toISOString());
    at(T('11:40'));
    await tick(w.setIds[1]);
    expect(ended(w.id)).toBe(T('11:40').toISOString());
    // The deploy guard sees it as active (idle well inside its 45-minute window).
    expect(await idleMinutes(w.id, T('11:45'))).toBe(5);
    at(T('11:50'));
    await app.inject({ method: 'PUT', url: `/workouts/${w.id}`, payload: { notes: 'Completed', endedAt: T('11:50').toISOString() } });
    expect(ended(w.id)).toBe(T('11:50').toISOString());
  });

  it('A: the page-hidden stamp also opens the window of a workout with no end time yet', async () => {
    const w = seedWorkout({ date: '2026-03-10', startedAt: T('08:00'), open: 2 });
    at(T('11:30'));
    await app.inject({ method: 'PATCH', url: `/workouts/${w.id}`, payload: { endedAt: T('11:30').toISOString() } });
    expect(ended(w.id)).toBe(T('11:30').toISOString());
  });

  it('B: a pause of more than 3 hours does not freeze a workout that still has sets to do', async () => {
    const w = seedWorkout({ date: '2026-03-10', startedAt: T('08:00'), endedAt: T('08:30'), open: 2, done: 1 });
    at(T('12:15'));
    await tick(w.setIds[0]);
    expect(ended(w.id)).toBe(T('12:15').toISOString());
    expect(await idleMinutes(w.id, T('12:20'))).toBe(5);
    // Ticking the very last set after another long pause still counts: it was open until this write.
    at(T('16:00'));
    await tick(w.setIds[1]);
    expect(ended(w.id)).toBe(T('16:00').toISOString());
  });

  it('B: Finish after a long pause is recorded', async () => {
    const w = seedWorkout({ date: '2026-03-10', startedAt: T('08:00'), endedAt: T('08:30'), done: 3 });
    at(T('13:00'));
    await app.inject({ method: 'PUT', url: `/workouts/${w.id}`, payload: { notes: 'Completed', endedAt: T('13:00').toISOString() } });
    expect(ended(w.id)).toBe(T('13:00').toISOString());
  });

  it('C: a workout that crosses midnight keeps extending, and its Finish stamp is kept', async () => {
    const w = seedWorkout({ date: '2026-03-10', startedAt: T('23:10'), endedAt: T('23:50'), open: 2, done: 2 });
    at(T('00:10', '11'));
    await tick(w.setIds[0]);
    expect(ended(w.id)).toBe(T('00:10', '11').toISOString());
    expect(await idleMinutes(w.id, T('00:15', '11'))).toBe(5);
    at(T('00:25', '11'));
    await app.inject({ method: 'PATCH', url: `/workouts/${w.id}`, payload: { endedAt: T('00:25', '11').toISOString() } });
    expect(ended(w.id)).toBe(T('00:25', '11').toISOString());
    at(T('00:40', '11'));
    await app.inject({ method: 'PUT', url: `/workouts/${w.id}`, payload: { notes: 'Completed', endedAt: T('00:40', '11').toISOString() } });
    expect(ended(w.id)).toBe(T('00:40', '11').toISOString());
  });

  it('original bug: a set edit from History on a later day does not move ended_at', async () => {
    const w = seedWorkout({ date: '2026-03-10', startedAt: T('08:00'), endedAt: T('09:00'), done: 3 });
    at(T('10:00', '12'));
    await app.inject({ method: 'PATCH', url: `/sets/${w.setIds[0]}?heartbeat=0`, payload: { reps: 9 } });
    await app.inject({ method: 'PATCH', url: `/sets/${w.setIds[1]}`, payload: { reps: 9 } }); // even without the opt-out
    expect(ended(w.id)).toBe(T('09:00').toISOString());
  });

  it('original bug: backgrounding or finishing an old /log/<id> on a later day does not move ended_at', async () => {
    // Left unfinished two days ago: open sets must not make it "live" today.
    const w = seedWorkout({ date: '2026-03-10', startedAt: T('08:00'), endedAt: T('09:00'), open: 2, done: 1 });
    at(T('10:00', '12'));
    await app.inject({ method: 'PATCH', url: `/workouts/${w.id}`, payload: { endedAt: T('10:00', '12').toISOString() } });
    await tick(w.setIds[0]);
    await app.inject({ method: 'PUT', url: `/workouts/${w.id}`, payload: { notes: 'Completed', endedAt: T('10:00', '12').toISOString() } });
    expect(ended(w.id)).toBe(T('09:00').toISOString());
    // And the early hours of the next day are not "continuing past midnight" for a workout that ended in the morning.
    const morning = seedWorkout({ date: '2026-03-10', startedAt: T('08:00'), endedAt: T('09:00'), open: 1 });
    at(T('00:30', '11'));
    await tick(morning.setIds[0]);
    expect(ended(morning.id)).toBe(T('09:00').toISOString());
  });

  it('same day: a finished workout is not re-opened hours later by the page-hidden stamp or a set edit', async () => {
    const w = seedWorkout({ date: '2026-03-10', startedAt: T('08:00'), endedAt: T('09:00'), done: 3, stretchOpen: 2 });
    at(T('21:00'));
    await app.inject({ method: 'PATCH', url: `/workouts/${w.id}`, payload: { endedAt: T('21:00').toISOString() } });
    await app.inject({ method: 'PATCH', url: `/sets/${w.setIds[0]}`, payload: { reps: 9 } });
    expect(ended(w.id)).toBe(T('09:00').toISOString());
  });

  it('the history edit opt-out holds even for a live workout', async () => {
    const w = seedWorkout({ date: '2026-03-10', startedAt: T('08:00'), endedAt: T('08:30'), open: 2 });
    at(T('08:40'));
    await app.inject({ method: 'PATCH', url: `/sets/${w.setIds[0]}?heartbeat=0`, payload: { reps: 9 } });
    expect(ended(w.id)).toBe(T('08:30').toISOString());
  });

  it('6: after an offline finish, the Finish stamp moves the end time back from the sync time', async () => {
    const w = seedWorkout({ date: '2026-03-10', startedAt: T('08:00'), endedAt: T('08:30'), open: 2, done: 1 });
    // The phone finished at 9:05 with no signal; the queue replays at 9:40.
    at(T('09:40'));
    await tick(w.setIds[0]);
    await tick(w.setIds[1]);
    expect(ended(w.id)).toBe(T('09:40').toISOString());
    await app.inject({ method: 'PUT', url: `/workouts/${w.id}`, payload: { notes: 'Completed', endedAt: T('09:05').toISOString() } });
    expect(ended(w.id)).toBe(T('09:05').toISOString());
  });

  it('6: a Finish stamp before started_at is refused; a page-hidden stamp never moves the end time back', async () => {
    const w = seedWorkout({ date: '2026-03-10', startedAt: T('08:00'), endedAt: T('09:00'), done: 2 });
    at(T('09:10'));
    await app.inject({ method: 'PUT', url: `/workouts/${w.id}`, payload: { notes: 'Completed', endedAt: T('07:00').toISOString() } });
    expect(ended(w.id)).toBe(T('09:00').toISOString());
    await app.inject({ method: 'PATCH', url: `/workouts/${w.id}`, payload: { endedAt: T('08:45').toISOString() } });
    expect(ended(w.id)).toBe(T('09:00').toISOString());
  });
});

describe('canMoveEnd', () => {
  const d = (iso: string) => new Date(iso);
  const check = async (w: { date: string; startedAt: string | null; endedAt: string | null }, iso: string, kind: 'heartbeat' | 'stamp' | 'finish' = 'heartbeat', open = false) =>
    (await import('../lib/session-window.js')).canMoveEnd(w, d(iso), kind, () => open);

  it("uses the America/Chicago date: 01:30 UTC on the 11th is still the 10th's workout", async () => {
    const w = { date: '2026-03-10', startedAt: '2026-03-11T00:40:00.000Z', endedAt: '2026-03-11T01:20:00.000Z' };
    expect(await check(w, '2026-03-11T01:30:00.000Z')).toBe(true);
    // The same instant against a workout dated the 11th (the UTC date) is not a match.
    expect(await check({ ...w, date: '2026-03-11' }, '2026-03-11T01:30:00.000Z')).toBe(false);
  });

  it('with an end time, a gap over 3 hours counts only while sets are still open', async () => {
    const w = { date: '2026-03-10', startedAt: '2026-03-10T15:00:00.000Z', endedAt: '2026-03-10T16:00:00.000Z' };
    expect(await check(w, '2026-03-10T19:00:00.000Z')).toBe(true);
    expect(await check(w, '2026-03-10T19:00:01.000Z')).toBe(false);
    expect(await check(w, '2026-03-10T19:00:01.000Z', 'heartbeat', true)).toBe(true);
    expect(await check(w, '2026-03-10T19:00:01.000Z', 'stamp', true)).toBe(true);
  });

  it('with no end time yet, the first activity opens the window whatever the gap', async () => {
    const w = { date: '2026-03-10', startedAt: '2026-03-10T13:00:00.000Z', endedAt: null };
    expect(await check(w, '2026-03-10T22:30:00.000Z')).toBe(true);
    expect(await check(w, '2026-03-10T22:30:00.000Z', 'stamp')).toBe(true);
    // Still not on a later day.
    expect(await check(w, '2026-03-12T16:00:00.000Z')).toBe(false);
  });

  it('heartbeats and stamps never move backwards; Finish may, but not before the start', async () => {
    const w = { date: '2026-03-10', startedAt: '2026-03-10T15:00:00.000Z', endedAt: '2026-03-10T16:00:00.000Z' };
    expect(await check(w, '2026-03-10T15:30:00.000Z')).toBe(false);
    expect(await check(w, '2026-03-10T15:30:00.000Z', 'stamp')).toBe(false);
    expect(await check(w, '2026-03-10T15:30:00.000Z', 'finish')).toBe(true);
    expect(await check(w, '2026-03-10T14:59:00.000Z', 'finish')).toBe(false);
  });

  it('nothing moves on a later day, open sets or not, Finish or not; and never without started_at', async () => {
    const w = { date: '2026-03-10', startedAt: '2026-03-10T15:00:00.000Z', endedAt: '2026-03-10T16:00:00.000Z' };
    for (const kind of ['heartbeat', 'stamp', 'finish'] as const) expect(await check(w, '2026-03-12T16:00:00.000Z', kind, true)).toBe(false);
    expect(await check({ date: '2026-03-10', startedAt: null, endedAt: null }, '2026-03-10T15:30:00.000Z', 'finish')).toBe(false);
    expect(await check(w, 'not a date')).toBe(false);
  });
});
