// POST /workouts/backlog: a back-logged workout is saved whole in one
// transaction, a retry never duplicates it, it is never "live", and its sets
// count as performed. Also: imports save completed sets, and a set added from
// the history edit page can be saved as completed.
// Schema comes from migrate.ts on a throwaway DATABASE_PATH. Values are made up.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-backlog-${randomUUID()}.db`);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let today: string;
let exA: number;
let exB: number;

const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) c FROM ${table}`).get() as { c: number }).c;
const snapshot = () => ({ workouts: count('workouts'), exercises: count('workout_exercises'), sets: count('sets'), keys: count('backlog_keys') });
const post = (payload: unknown) => app.inject({ method: 'POST', url: '/workouts/backlog', payload: payload as object });
const body = (key: string, date = '2026-01-10') => ({
  date,
  clientKey: key,
  exercises: [
    { exerciseId: exA, sets: [{ reps: 5, weightKg: 60 }, { reps: 5, weightKg: 62.5 }] },
    { exerciseId: exB, sets: [{ reps: 10, weightKg: 20 }] },
  ],
});

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  today = (await import('../lib/dates.js')).localDate();
  exA = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Backlog Test Press')").run().lastInsertRowid);
  exB = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Backlog Test Row')").run().lastInsertRowid);
  const { workoutRoutes } = await import('./workouts.js');
  const { importRoutes } = await import('./import.js');
  const { hrRoutes } = await import('./hr.js');
  const { applyErrorHandler } = await import('../lib/http.js');
  app = Fastify();
  app.addContentTypeParser('text/plain', { parseAs: 'string' }, (_req, body, done) => done(null, body));
  applyErrorHandler(app);
  await app.register(workoutRoutes);
  await app.register(importRoutes);
  await app.register(hrRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('POST /workouts/backlog', () => {
  it('saves the workout, its exercises and its sets in one call, all completed', async () => {
    const before = snapshot();
    const res = await post(body('key-one-0001'));
    expect(res.statusCode).toBe(201);
    const saved = res.json();
    expect(saved).toMatchObject({ date: '2026-01-10', startedAt: null, endedAt: null, duplicate: false });
    expect(snapshot()).toEqual({ workouts: before.workouts + 1, exercises: before.exercises + 2, sets: before.sets + 3, keys: before.keys + 1 });

    const detail = (await app.inject({ method: 'GET', url: `/workouts/${saved.id}` })).json();
    expect(detail.exercises.map((e: { exerciseId: number; displayOrder: number }) => [e.exerciseId, e.displayOrder])).toEqual([[exA, 0], [exB, 1]]);
    const sets = detail.exercises.flatMap((e: { sets: unknown[] }) => e.sets);
    expect(sets).toHaveLength(3);
    expect(sets.every((s: { completed: boolean }) => s.completed === true)).toBe(true);
    expect(detail.exercises[0].sets.map((s: { reps: number; weightKg: number }) => [s.reps, s.weightKg])).toEqual([[5, 60], [5, 62.5]]);
  });

  it('retry with the same key returns the first workout and writes nothing', async () => {
    const first = (await post(body('key-retry-0001'))).json();
    const before = snapshot();
    const again = await post(body('key-retry-0001'));
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ id: first.id, duplicate: true });
    expect(snapshot()).toEqual(before);
  });

  it('a negative (assisted) weight retried under one key is a duplicate with the same id', async () => {
    const assisted = (key: string) => ({ date: '2026-01-10', clientKey: key, exercises: [{ exerciseId: exA, sets: [{ reps: 8, weightKg: -13.6 }] }] });
    const first = await post(assisted('key-assist-001'));
    expect(first.statusCode).toBe(201);
    const again = await post(assisted('key-assist-001'));
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ id: first.json().id, duplicate: true });
  });

  it('same key with an EDITED body is a conflict: nothing is written and the edit is not silently dropped', async () => {
    const first = (await post(body('key-edit-00001'))).json();
    const before = snapshot();
    const edited = body('key-edit-00001');
    edited.exercises[0].sets.push({ reps: 3, weightKg: 70 });
    const res = await post(edited);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ workoutId: first.id });
    expect(res.json().error).toMatch(/already saved/i);
    expect(snapshot()).toEqual(before);
    // A changed date or a reordered exercise list is an edit too.
    expect((await post(body('key-edit-00001', '2026-01-11'))).statusCode).toBe(409);
    const reordered = body('key-edit-00001');
    reordered.exercises.reverse();
    expect((await post(reordered)).statusCode).toBe(409);
    // The untouched body is still a plain retry.
    expect((await post(body('key-edit-00001'))).statusCode).toBe(200);
    expect(snapshot()).toEqual(before);
  });

  it('a different key is a different workout', async () => {
    const a = (await post(body('key-diff-000A'))).json();
    const b = (await post(body('key-diff-000B'))).json();
    expect(b.id).not.toBe(a.id);
  });

  it('is atomic: a failure partway through leaves nothing behind, and the retry then succeeds', async () => {
    const before = snapshot();
    const bad = body('key-atomic-001');
    bad.exercises[1].exerciseId = 999_999; // second exercise does not exist
    const res = await post(bad);
    expect(res.statusCode).toBe(400);
    expect(snapshot()).toEqual(before);

    // Even if the failure comes from the database itself, mid-transaction.
    sqlite.exec(`CREATE TRIGGER fail_second_exercise BEFORE INSERT ON workout_exercises
                 WHEN NEW.display_order = 1 BEGIN SELECT RAISE(ABORT, 'boom'); END`);
    try {
      const boom = await post(body('key-atomic-001'));
      expect(boom.statusCode).toBeGreaterThanOrEqual(400);
      expect(snapshot()).toEqual(before);
    } finally {
      sqlite.exec('DROP TRIGGER fail_second_exercise');
    }

    // Same key again once the fault is gone: exactly one full workout.
    const ok = await post(body('key-atomic-001'));
    expect(ok.statusCode).toBe(201);
    expect(snapshot()).toEqual({ workouts: before.workouts + 1, exercises: before.exercises + 2, sets: before.sets + 3, keys: before.keys + 1 });
  });

  it('deleting the workout frees its key', async () => {
    const first = (await post(body('key-delete-001'))).json();
    await app.inject({ method: 'DELETE', url: `/workouts/${first.id}` });
    const again = await post(body('key-delete-001'));
    expect(again.statusCode).toBe(201);
    expect(again.json().id).not.toBe(first.id);
  });

  it('validates the body', async () => {
    const before = snapshot();
    expect((await post({ ...body('key-valid-0001'), clientKey: undefined })).statusCode).toBe(400);
    expect((await post({ ...body('key-valid-0001'), clientKey: 'short' })).statusCode).toBe(400);
    expect((await post({ ...body('key-valid-0001'), date: '01/10/2026' })).statusCode).toBe(400);
    expect((await post({ ...body('key-valid-0001'), exercises: [] })).statusCode).toBe(400);
    const negative = body('key-valid-0001');
    negative.exercises[0].sets[0].reps = -1;
    expect((await post(negative)).statusCode).toBe(400);
    expect(snapshot()).toEqual(before);
  });

  it('rejects an exercise with no sets', async () => {
    const before = snapshot();
    const empty = body('key-nosets-001');
    empty.exercises[1].sets = [];
    const res = await post(empty);
    expect(res.statusCode).toBe(400);
    expect(snapshot()).toEqual(before);
  });

  it('rejects dates that do not exist, with a message a person can read', async () => {
    const before = snapshot();
    for (const date of ['2026-13-45', '2026-02-30', '2025-02-29', '0000-00-00']) {
      const res = await post(body('key-baddate-01', date));
      expect(res.statusCode, date).toBe(400);
      expect(res.json().error, date).toMatch(/not a real date/i);
    }
    expect((await post(body('key-leapday-01', '2024-02-29'))).statusCode).toBe(201);
    expect(snapshot().workouts).toBe(before.workouts + 1);
  });

  it('rejects a date in the future (after today in America/Chicago); today is fine', async () => {
    const before = snapshot();
    const { addDays } = await import('../lib/dates.js');
    const res = await post(body('key-future-001', addDays(today, 1)));
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/future/i);
    expect(snapshot()).toEqual(before);
    expect((await post(body('key-future-001', today))).statusCode).toBe(201);
  });
});

describe('a back-log dated today is not a live workout', () => {
  let id: number;

  it('has no started_at / ended_at, unlike a workout started live today', async () => {
    const saved = (await post(body('key-today-0001', today))).json();
    id = saved.id;
    expect(saved.startedAt).toBeNull();
    expect(saved.endedAt).toBeNull();
    const live = (await app.inject({ method: 'POST', url: '/workouts', payload: { date: today } })).json();
    expect(typeof live.startedAt).toBe('string'); // the path the old back-log page used
    await app.inject({ method: 'DELETE', url: `/workouts/${live.id}` });
  });

  it('opens no heart-rate window: a sample taken right now attaches to nothing', async () => {
    const res = await app.inject({
      method: 'POST', url: '/hr-samples',
      payload: { samples: `${new Date().toISOString()},120` },
    });
    expect(res.statusCode).toBeLessThan(300);
    expect(JSON.stringify(res.json())).not.toContain(`"workoutId":${id}`);
    expect((sqlite.prepare('SELECT COUNT(*) c FROM workout_hr_samples WHERE workout_id = ?').get(id) as { c: number }).c).toBe(0);
  });

  it('does not trip the deploy guard (scripts/check-active-workout.sh)', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address() as { port: number };
    // Async spawn: the guard curls this very process, so the event loop must stay free.
    const guard = await new Promise<{ status: number | null; out: string }>((resolve) => {
      const child = spawn('bash', [path.join(REPO_ROOT, 'scripts/check-active-workout.sh')], {
        env: { ...process.env, FITLOCAL_API_BASE: `http://127.0.0.1:${addr.port}`, FITLOCAL_API_KEY: 'unused-in-dev', FITLOCAL_CHECK_TODAY: today },
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('close', (status) => resolve({ status, out }));
    });
    expect(guard.out).toContain('safe to deploy');
    expect(guard.status).toBe(0);
  });
});

describe('other writers of after-the-fact sets', () => {
  it('CSV import saves completed sets', async () => {
    const csv = [
      'Date,Exercise,Reps,Weight(kg),Duration(s),isWarmup',
      '2025-02-03 10:00:00,Backlog Test Press,5,50,0,0',
      '2025-02-03 10:05:00,Backlog Test Press,5,52.5,0,0',
    ].join('\n');
    const res = await app.inject({ method: 'POST', url: '/import/fitbod', payload: csv, headers: { 'content-type': 'text/plain' } });
    expect(res.statusCode).toBe(201);
    const rows = sqlite.prepare(
      `SELECT s.completed FROM sets s JOIN workout_exercises we ON we.id = s.workout_exercise_id
       JOIN workouts w ON w.id = we.workout_id WHERE w.date = '2025-02-03'`,
    ).all() as { completed: number }[];
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.completed === 1)).toBe(true);
  });

  it('a set added from the history edit page can be saved completed; the live log default stays unticked', async () => {
    const w = (await app.inject({ method: 'POST', url: '/workouts', payload: { date: '2026-01-02' } })).json();
    const we = (await app.inject({ method: 'POST', url: `/workouts/${w.id}/exercises`, payload: { exerciseId: exA } })).json();
    const done = await app.inject({ method: 'POST', url: `/workout-exercises/${we.id}/sets`, payload: { reps: 8, weightKg: 40, completed: true } });
    const planned = await app.inject({ method: 'POST', url: `/workout-exercises/${we.id}/sets`, payload: { reps: 8, weightKg: 40 } });
    expect(done.json().completed).toBe(true);
    expect(planned.json().completed).toBe(false);
  });
});
