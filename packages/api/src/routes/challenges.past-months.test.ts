// A target met in a past month is completed on the next home-page load:
// GET /challenges/current completes unfinished PAST months too, so a month the
// lifter never reopened the home page in still counts in /challenges/history.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH. All data is made up.
// Past months are in 2020, safely before whatever "now" is.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-challenges-past-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let exId: number;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  exId = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Past Challenge Test Press')").run().lastInsertRowid);
  const { challengeRoutes } = await import('./challenges.js');
  app = Fastify();
  await app.register(challengeRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  sqlite?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

beforeEach(() => {
  for (const table of ['challenges', 'sets', 'workout_exercises', 'workouts']) sqlite.exec(`DELETE FROM ${table}`);
});

interface SetSpec { kg?: number; reps?: number; warmup?: boolean; done?: boolean }

// One workout on `date` with one row per set in `sets` (default: one ticked 10 x 10 kg set).
function workout(date: string, sets: SetSpec[] = [{}]) {
  const w = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run(date).lastInsertRowid);
  const we = Number(sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id) VALUES (?, ?)').run(w, exId).lastInsertRowid);
  for (const s of sets) {
    sqlite
      .prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed) VALUES (?, ?, ?, ?, ?)')
      .run(we, s.reps ?? 10, s.kg ?? 10, s.warmup ? 1 : 0, s.done === false ? 0 : 1);
  }
}

function challenge(month: string, type: string, target: number, completedAt?: string, completed: number | null = completedAt ? 1 : 0) {
  sqlite
    .prepare('INSERT INTO challenges (month, type, description, target_value, unit, completed, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(month, type, 'made up', target, type === 'volume' ? 'lbs' : type, completed, completedAt ?? null);
}

interface Row { month: string; type: string; target_value: number; completed: number | null; completed_at: string | null }
const rows = () => sqlite.prepare('SELECT month, type, target_value, completed, completed_at FROM challenges ORDER BY month, id').all() as Row[];
const get = (month: string) => rows().find(r => r.month === month)!;
const poke = () => app.inject({ method: 'GET', url: '/challenges/current' });

describe('GET /challenges/current completes met past months', () => {
  it('workouts: a met month is completed, dated the last performed workout of that month', async () => {
    challenge('2020-03', 'workouts', 3);
    workout('2020-03-02');
    workout('2020-03-16');
    workout('2020-03-27');
    workout('2020-04-01'); // next month: not part of March
    await poke();
    expect(get('2020-03')).toMatchObject({ completed: 1, completed_at: '2020-03-27T12:00:00.000Z' });
  });

  it('sets: a met month is completed; warmups do not count toward the target', async () => {
    challenge('2020-05', 'sets', 3);
    workout('2020-05-04', [{}, {}, { warmup: true }]); // 2 working sets + a warmup: not met
    await poke();
    expect(get('2020-05').completed).toBe(0);
    workout('2020-05-20', [{}]); // third working set
    await poke();
    expect(get('2020-05')).toMatchObject({ completed: 1, completed_at: '2020-05-20T12:00:00.000Z' });
  });

  it('volume: compares whole lbs to the lbs target (1000 kg = 2,205 lbs)', async () => {
    challenge('2020-06', 'volume', 2205);
    challenge('2020-07', 'volume', 2206);
    workout('2020-06-10', [{ kg: 100, reps: 10 }]);
    workout('2020-07-10', [{ kg: 100, reps: 10 }]);
    await poke();
    expect(get('2020-06')).toMatchObject({ completed: 1, completed_at: '2020-06-10T12:00:00.000Z' });
    expect(get('2020-07')).toMatchObject({ completed: 0, completed_at: null });
  });

  it('treats a NULL completed flag as unfinished', async () => {
    challenge('2020-03', 'workouts', 1, undefined, null);
    workout('2020-03-09');
    await poke();
    expect(get('2020-03')).toMatchObject({ completed: 1, completed_at: '2020-03-09T12:00:00.000Z' });
  });

  it('an unmet month stays open', async () => {
    challenge('2020-03', 'workouts', 3);
    workout('2020-03-02');
    workout('2020-03-16');
    await poke();
    expect(get('2020-03')).toMatchObject({ completed: 0, completed_at: null });
  });

  it('unticked (planned) sets and workouts do not count', async () => {
    challenge('2020-03', 'workouts', 2);
    challenge('2020-04', 'sets', 2);
    challenge('2020-05', 'volume', 100);
    workout('2020-03-02');
    workout('2020-03-16', [{ done: false }]); // planned, never ticked
    workout('2020-04-02', [{}, { done: false }]);
    workout('2020-05-02', [{ kg: 100, done: false }]);
    await poke();
    expect(rows().map(r => r.completed)).toEqual([0, 0, 0]);
  });

  it('dates the completion by the last performed workout, ignoring a later unticked one', async () => {
    challenge('2020-03', 'workouts', 1);
    workout('2020-03-05');
    workout('2020-03-25', [{ done: false }]);
    await poke();
    expect(get('2020-03')).toMatchObject({ completed: 1, completed_at: '2020-03-05T12:00:00.000Z' });
  });

  it('a zero target with no performed workout in the month has no day to date by and stays open', async () => {
    challenge('2020-03', 'workouts', 0);
    await poke();
    expect(get('2020-03')).toMatchObject({ completed: 0, completed_at: null });
  });

  it('an already completed month keeps its completedAt and target', async () => {
    challenge('2020-03', 'workouts', 1, '2020-03-05T17:42:00.000Z');
    workout('2020-03-02');
    workout('2020-03-27');
    await poke();
    expect(get('2020-03')).toMatchObject({ completed: 1, completed_at: '2020-03-05T17:42:00.000Z', target_value: 1 });
  });

  it('never clears a completed flag, even when the data no longer meets the target', async () => {
    challenge('2020-03', 'workouts', 5, '2020-03-05T17:42:00.000Z');
    workout('2020-03-02');
    await poke();
    expect(get('2020-03')).toMatchObject({ completed: 1, completed_at: '2020-03-05T17:42:00.000Z' });
  });

  it('a second request changes nothing, creates no past challenges and leaves targets alone', async () => {
    challenge('2020-03', 'workouts', 2);
    challenge('2020-04', 'sets', 50);
    workout('2020-03-02');
    workout('2020-03-12');
    workout('2020-02-12'); // a month with data but no challenge row
    await poke();
    const first = rows();
    await poke();
    expect(rows()).toEqual(first);
    expect(first.map(r => [r.month, r.target_value])).toEqual([['2020-03', 2], ['2020-04', 50]]);
  });

  it('completes past months even when the current month has too little data for a new challenge', async () => {
    challenge('2020-03', 'workouts', 1);
    workout('2020-03-02');
    const res = await poke();
    expect(res.json()).toEqual({ challenge: null, reason: 'Need at least 4 weeks of data' });
    expect(get('2020-03').completed).toBe(1);
  });

  it('shows the completed month in /challenges/history', async () => {
    challenge('2020-03', 'workouts', 1);
    workout('2020-03-02');
    await poke();
    const history = (await app.inject({ method: 'GET', url: '/challenges/history' })).json() as { challenges: { month: string; completed: boolean; completedAt: string | null }[] };
    expect(history.challenges).toMatchObject([{ month: '2020-03', completed: true, completedAt: '2020-03-02T12:00:00.000Z' }]);
  });
});
