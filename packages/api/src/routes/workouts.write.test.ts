// Write paths of the workout log that had no test: the batch start the generate
// page uses (POST /workouts/start), workout edits, deletes and their cascades,
// the history list, and the plain set routes (POST / PATCH / DELETE /sets).
// The swap / add / finish round-trips live in log-flow.test.ts.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH (CLAUDE.md), with
// foreign keys on, as in production. All data is made up.
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-workouts-write-${randomUUID()}.db`);
const ORIGINAL_TZ = process.env.TZ;

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
const ex: Record<string, number> = {};

beforeAll(async () => {
  process.env.TZ = 'UTC'; // what Fly and CI run with
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  for (const [key, name] of Object.entries({
    press: 'WriteTest Overhead Press',
    row: 'WriteTest Cable Row',
    squat: 'WriteTest Front Squat',
  })) {
    ex[key] = Number(sqlite.prepare('INSERT INTO exercises (name) VALUES (?)').run(name).lastInsertRowid);
  }
  const { applyErrorHandler } = await import('../lib/http.js');
  const { workoutRoutes } = await import('./workouts.js');
  const { setRoutes } = await import('./sets.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(workoutRoutes);
  await app.register(setRoutes);
  await app.ready();
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await app?.close();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const counts = () => ({ workouts: count('workouts'), exercises: count('workout_exercises'), sets: count('sets') });

function freeze(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

interface Detail {
  id: number;
  date: string;
  notes: string | null;
  startedAt: string | null;
  endedAt: string | null;
  exercises: {
    id: number;
    exerciseId: number;
    displayOrder: number;
    supersetGroup: number | null;
    sets: { id: number; reps: number | null; weightKg: number | null; isWarmup: number | boolean | null; completed: boolean; rpe: number | null }[];
  }[];
}

async function getWorkout(id: number): Promise<Detail> {
  const res = await app.inject({ method: 'GET', url: `/workouts/${id}` });
  expect(res.statusCode).toBe(200);
  return res.json();
}

// The body the generate page sends when "Start workout" is tapped.
function startBody(date: string) {
  return {
    date,
    notes: 'push day',
    locationProfile: 'Full Gym',
    exercises: [
      {
        exerciseId: ex.press,
        displayOrder: 0,
        supersetGroup: 1,
        sets: [
          { reps: 10, weightKg: 20, isWarmup: true },
          { reps: 8, weightKg: 40 },
          { reps: 8, weightKg: 40 },
        ],
      },
      { exerciseId: ex.row, displayOrder: 1, supersetGroup: 1, sets: [{ reps: 12, weightKg: 50 }] },
      { exerciseId: ex.squat, displayOrder: 2, sets: [] },
    ],
  };
}

async function startWorkout(date = '2026-02-03') {
  const res = await app.inject({ method: 'POST', url: '/workouts/start', payload: startBody(date) });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: number; date: string; startedAt: string | null };
}

describe('POST /workouts/start', () => {
  it('creates the workout, its exercises and its sets, readable the way the log page reloads them', async () => {
    const created = await startWorkout();
    const w = await getWorkout(created.id);
    expect(w.date).toBe('2026-02-03');
    expect(w.notes).toBe('push day');
    expect(w.exercises.map(e => [e.exerciseId, e.displayOrder, e.supersetGroup])).toEqual([
      [ex.press, 0, 1],
      [ex.row, 1, 1],
      [ex.squat, 2, null],
    ]);
    const press = w.exercises[0];
    expect(press.sets.map(s => [s.reps, s.weightKg, !!s.isWarmup])).toEqual([
      [10, 20, true],
      [8, 40, false],
      [8, 40, false],
    ]);
    // A generated workout starts with nothing ticked.
    expect(w.exercises.flatMap(e => e.sets).every(s => s.completed === false)).toBe(true);
    expect(w.exercises[2].sets).toEqual([]);
  });

  it('an unknown exercise id fails the whole start: no half-built workout is left behind', async () => {
    const before = counts();
    const body = startBody('2026-02-04');
    body.exercises[2].exerciseId = 999_999; // the last one, after two good inserts
    const res = await app.inject({ method: 'POST', url: '/workouts/start', payload: body });
    expect(res.statusCode).toBe(409);
    expect(counts()).toEqual(before);
    expect(sqlite.prepare("SELECT id FROM workouts WHERE date = '2026-02-04'").all()).toEqual([]);
  });

  it('rejects a body without exercises, or a set without reps and weight, and writes nothing', async () => {
    const before = counts();
    const noExercises = await app.inject({ method: 'POST', url: '/workouts/start', payload: { date: '2026-02-05' } });
    expect(noExercises.statusCode).toBe(400);
    const badSet = await app.inject({
      method: 'POST',
      url: '/workouts/start',
      payload: { date: '2026-02-05', exercises: [{ exerciseId: ex.press, displayOrder: 0, sets: [{ reps: 8 }] }] },
    });
    expect(badSet.statusCode).toBe(400);
    expect(badSet.json().error).toBe('Validation failed');
    expect(counts()).toEqual(before);
  });

  it('an evening start (Central) dated today is a live workout, even though UTC is already tomorrow', async () => {
    freeze('2026-12-10T02:15:00Z'); // 8:15 pm CST on Dec 9
    const live = await startWorkout('2026-12-09');
    expect(live.startedAt).toBe('2026-12-10T02:15:00.000Z');
    // The UTC date is not "today" for the user: a workout dated Dec 10 is not live yet.
    const utcDated = await startWorkout('2026-12-10');
    expect(utcDated.startedAt).toBeNull();
  });

  it('a back-logged start (a past date) gets no HR window', async () => {
    freeze('2026-12-10T18:00:00Z');
    const old = await startWorkout('2026-12-01');
    expect(old.startedAt).toBeNull();
  });
});

describe('POST /workouts in the evening (Central)', () => {
  it('stamps started_at for the Central date, not the UTC date', async () => {
    freeze('2026-07-02T01:30:00Z'); // 8:30 pm CDT on Jul 1
    const today = await app.inject({ method: 'POST', url: '/workouts', payload: { date: '2026-07-01' } });
    expect(today.json().startedAt).toBe('2026-07-02T01:30:00.000Z');
    const tomorrow = await app.inject({ method: 'POST', url: '/workouts', payload: { date: '2026-07-02' } });
    expect(tomorrow.json().startedAt).toBeNull();
  });

  it('requires a date', async () => {
    const res = await app.inject({ method: 'POST', url: '/workouts', payload: { notes: 'no date' } });
    expect(res.statusCode).toBe(400);
  });
});

describe('editing a workout (PUT / PATCH /workouts/:id)', () => {
  it.each(['PUT', 'PATCH'] as const)('%s changes only the fields sent', async (method) => {
    const { id } = await startWorkout('2026-02-10');
    const res = await app.inject({ method, url: `/workouts/${id}`, payload: { effortRating: 7 } });
    expect(res.statusCode).toBe(200);
    const row = res.json();
    expect(row.effortRating).toBe(7);
    expect(row.notes).toBe('push day');
    expect(row.date).toBe('2026-02-10');
    // The exercises and sets are untouched by a workout-level edit.
    const w = await getWorkout(id);
    expect(w.exercises).toHaveLength(3);
    expect(w.exercises[0].sets).toHaveLength(3);
  });

  it.each(['PUT', 'PATCH'] as const)('%s rejects an effort rating outside 1-10 or not whole, and keeps the stored one', async (method) => {
    const { id } = await startWorkout('2026-02-17');
    await app.inject({ method: 'PATCH', url: `/workouts/${id}`, payload: { effortRating: 6 } });
    for (const effortRating of [0, 11, -3, 5.5, 99]) {
      const res = await app.inject({ method, url: `/workouts/${id}`, payload: { effortRating, notes: 'changed' } });
      expect(res.statusCode, `${method} ${effortRating}`).toBe(400);
    }
    const row = sqlite.prepare('SELECT effort_rating AS effort, notes FROM workouts WHERE id = ?').get(id);
    expect(row).toEqual({ effort: 6, notes: 'push day' });
  });

  it.each(['PUT', 'PATCH'] as const)('%s accepts effort 1 and 10, and null clears it', async (method) => {
    const { id } = await startWorkout('2026-02-18');
    for (const [effortRating, stored] of [[1, 1], [10, 10], [null, null]] as const) {
      const res = await app.inject({ method, url: `/workouts/${id}`, payload: { effortRating } });
      expect(res.statusCode, `${method} ${effortRating}`).toBe(200);
      expect(res.json().effortRating).toBe(stored);
      const row = sqlite.prepare('SELECT effort_rating AS effort FROM workouts WHERE id = ?').get(id);
      expect(row).toEqual({ effort: stored });
    }
  });

  it('moving a workout to another date (history edit) keeps its sets', async () => {
    const { id } = await startWorkout('2026-02-11');
    const res = await app.inject({ method: 'PATCH', url: `/workouts/${id}`, payload: { date: '2026-02-12' } });
    expect(res.statusCode).toBe(200);
    const w = await getWorkout(id);
    expect(w.date).toBe('2026-02-12');
    expect(w.exercises.flatMap(e => e.sets)).toHaveLength(4);
  });

  it('notes can be cleared with null', async () => {
    const { id } = await startWorkout('2026-02-13');
    const cleared = await app.inject({ method: 'PATCH', url: `/workouts/${id}`, payload: { notes: null } });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().notes).toBeNull();
    expect((await getWorkout(id)).date).toBe('2026-02-13');
  });

  it('a null date is a 400 and leaves the stored date alone', async () => {
    const { id } = await startWorkout('2026-02-15');
    const res = await app.inject({ method: 'PATCH', url: `/workouts/${id}`, payload: { date: null } });
    expect(res.statusCode).toBe(400);
    expect((await getWorkout(id)).date).toBe('2026-02-15');
  });

  it('a date that is not a real YYYY-MM-DD day is a 400 on create, start and edit, and writes nothing', async () => {
    const { id } = await startWorkout('2026-02-16');
    const before = counts();
    for (const date of ['2026-02-16T03:00:00.000Z', '2/16/2026', 'tomorrow', '', '2026-02-31', '2026-13-01', null, 20260216]) {
      const label = JSON.stringify(date);
      const create = await app.inject({ method: 'POST', url: '/workouts', payload: { date } });
      expect(create.statusCode, `create ${label}`).toBe(400);
      const start = await app.inject({ method: 'POST', url: '/workouts/start', payload: { date, exercises: [] } });
      expect(start.statusCode, `start ${label}`).toBe(400);
      for (const method of ['PUT', 'PATCH'] as const) {
        const edit = await app.inject({ method, url: `/workouts/${id}`, payload: { date, notes: 'changed' } });
        expect(edit.statusCode, `${method} ${label}`).toBe(400);
      }
    }
    expect(counts()).toEqual(before);
    const w = await getWorkout(id);
    expect([w.date, w.notes]).toEqual(['2026-02-16', 'push day']);
  });

  it('cannot re-point a workout at another id, and a body of only unknown keys is a 400', async () => {
    const { id } = await startWorkout('2026-02-14');
    const res = await app.inject({ method: 'PATCH', url: `/workouts/${id}`, payload: { id: 1, notes: 'kept' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(id);
    const empty = await app.inject({ method: 'PATCH', url: `/workouts/${id}`, payload: { id: 1, bogus: true } });
    expect(empty.statusCode).toBe(400);
  });

  it('an unknown workout is a 404, a non-numeric id a 400', async () => {
    const missing = await app.inject({ method: 'PATCH', url: '/workouts/999999', payload: { notes: 'x' } });
    expect(missing.statusCode).toBe(404);
    const bad = await app.inject({ method: 'PATCH', url: '/workouts/abc', payload: { notes: 'x' } });
    expect(bad.statusCode).toBe(400);
  });
});

describe('deleting workouts', () => {
  it('DELETE /workouts/:id removes its exercises and sets, and nothing else', async () => {
    const keep = await startWorkout('2026-03-01');
    const gone = await startWorkout('2026-03-02');
    const before = counts();
    const res = await app.inject({ method: 'DELETE', url: `/workouts/${gone.id}` });
    expect(res.statusCode).toBe(204);
    expect(counts()).toEqual({
      workouts: before.workouts - 1,
      exercises: before.exercises - 3,
      sets: before.sets - 4,
    });
    expect((await app.inject({ method: 'GET', url: `/workouts/${gone.id}` })).statusCode).toBe(404);
    expect((await getWorkout(keep.id)).exercises.flatMap(e => e.sets)).toHaveLength(4);
    // No orphan rows point at the deleted workout.
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM workout_exercises WHERE workout_id = ?').get(gone.id)).toEqual({ n: 0 });
    expect(
      sqlite.prepare('SELECT COUNT(*) AS n FROM sets WHERE workout_exercise_id NOT IN (SELECT id FROM workout_exercises)').get(),
    ).toEqual({ n: 0 });
  });

  it('DELETE /workouts/bulk removes exactly the listed workouts, ignoring ids that are already gone', async () => {
    const a = await startWorkout('2026-03-03');
    const b = await startWorkout('2026-03-04');
    const c = await startWorkout('2026-03-05');
    const res = await app.inject({ method: 'DELETE', url: '/workouts/bulk', payload: { ids: [a.id, 999_999, c.id] } });
    expect(res.statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: `/workouts/${a.id}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/workouts/${c.id}` })).statusCode).toBe(404);
    expect((await getWorkout(b.id)).exercises).toHaveLength(3);
  });

  it('DELETE /workouts/bulk refuses an empty or malformed list and deletes nothing', async () => {
    const before = counts();
    for (const payload of [{ ids: [] }, {}, { ids: ['all'] }, { ids: 'all' }]) {
      const res = await app.inject({ method: 'DELETE', url: '/workouts/bulk', payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(counts()).toEqual(before);
  });

  it('"bulk" is not read as a workout id', async () => {
    // DELETE /workouts/bulk without a body must fail validation, not fall through
    // to DELETE /workouts/:id.
    const before = counts();
    const res = await app.inject({ method: 'DELETE', url: '/workouts/bulk' });
    expect(res.statusCode).toBe(400);
    expect(counts()).toEqual(before);
  });
});

describe('GET /workouts (history list)', () => {
  interface Row { id: number; date: string; exerciseCount: number; setCount: number; exerciseNames?: string[] }
  const list = async (query = '') => (await app.inject({ method: 'GET', url: `/workouts${query}` })).json() as Row[];

  // Each test gets the same three workouts and nothing else, newest last created.
  let older: { id: number };
  let newer: { id: number };
  let empty: { id: number };
  beforeEach(async () => {
    sqlite.prepare('DELETE FROM workouts').run();
    older = await startWorkout('2031-01-01');
    newer = await startWorkout('2031-01-02');
    empty = (await app.inject({ method: 'POST', url: '/workouts', payload: { date: '2031-01-03' } })).json();
  });

  it('lists newest first with exercise and set counts', async () => {
    const rows = await list();
    expect(rows.map(r => r.id)).toEqual([empty.id, newer.id, older.id]);
    expect(rows.map(r => [r.exerciseCount, r.setCount])).toEqual([[0, 0], [3, 4], [3, 4]]);
    expect(rows[0].exerciseNames).toBeUndefined();
  });

  it('pages with limit and offset', async () => {
    expect((await list('?limit=2')).map(r => r.id)).toEqual([empty.id, newer.id]);
    expect((await list('?limit=2&offset=1')).map(r => r.id)).toEqual([newer.id, older.id]);
    expect((await list('?limit=2&offset=2')).map(r => r.id)).toEqual([older.id]);
    expect(await list('?offset=3')).toEqual([]);
  });

  it('detail=true adds the exercise names', async () => {
    const rows = await list('?detail=true');
    expect(rows.map(r => r.exerciseNames?.slice().sort())).toEqual([
      [],
      ['WriteTest Cable Row', 'WriteTest Front Squat', 'WriteTest Overhead Press'],
      ['WriteTest Cable Row', 'WriteTest Front Squat', 'WriteTest Overhead Press'],
    ]);
  });

  it('exerciseName filters to workouts that contain a matching exercise', async () => {
    const onlySquat = (await app.inject({ method: 'POST', url: '/workouts', payload: { date: '2031-02-01' } })).json();
    await app.inject({ method: 'POST', url: `/workouts/${onlySquat.id}/exercises`, payload: { exerciseId: ex.squat } });
    const pressRows = await list('?exerciseName=overhead');
    expect(pressRows.map(r => r.id)).toEqual([newer.id, older.id]);
    const squatRows = await list('?exerciseName=Front%20Squat');
    expect(squatRows.map(r => r.id)).toEqual([onlySquat.id, newer.id, older.id]);
    expect(await list('?exerciseName=no-such-exercise')).toEqual([]);
  });
});

describe('set routes', () => {
  async function oneExercise() {
    const w = (await app.inject({ method: 'POST', url: '/workouts', payload: { date: '2026-04-01' } })).json();
    const we = (
      await app.inject({ method: 'POST', url: `/workouts/${w.id}/exercises`, payload: { exerciseId: ex.press } })
    ).json();
    return { workoutId: w.id as number, weId: we.id as number };
  }

  it('POST /sets adds an unticked set that the workout reads back', async () => {
    const { workoutId, weId } = await oneExercise();
    const res = await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: weId, reps: 8, weightKg: 42.5 } });
    expect(res.statusCode).toBe(201);
    const w = await getWorkout(workoutId);
    expect(w.exercises[0].sets.map(s => [s.id, s.reps, s.weightKg, s.completed])).toEqual([[res.json().id, 8, 42.5, false]]);
  });

  it('POST /sets for an exercise that is gone (deleted on another device) is a 409, not a stray set', async () => {
    const before = count('sets');
    const res = await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: 999_999, reps: 8, weightKg: 40 } });
    expect(res.statusCode).toBe(409);
    expect(count('sets')).toBe(before);
  });

  it('PATCH /sets/:id changes only the fields sent, and ticking a set keeps its numbers', async () => {
    const { workoutId, weId } = await oneExercise();
    const set = (
      await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: weId, reps: 8, weightKg: 40, rpe: 7 } })
    ).json();
    const weight = await app.inject({ method: 'PATCH', url: `/sets/${set.id}`, payload: { weightKg: 45 } });
    expect(weight.statusCode).toBe(200);
    const tick = await app.inject({ method: 'PATCH', url: `/sets/${set.id}`, payload: { completed: true } });
    expect(tick.statusCode).toBe(200);
    const s = (await getWorkout(workoutId)).exercises[0].sets[0];
    expect([s.reps, s.weightKg, s.rpe, s.completed]).toEqual([8, 45, 7, true]);
  });

  it('PATCH /sets/:id with null clears a value; a decimal weight survives exactly', async () => {
    const { workoutId, weId } = await oneExercise();
    const set = (
      await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: weId, reps: 8, weightKg: 40, rpe: 9 } })
    ).json();
    await app.inject({ method: 'PATCH', url: `/sets/${set.id}`, payload: { rpe: null, weightKg: 61.2349 } });
    const s = (await getWorkout(workoutId)).exercises[0].sets[0];
    expect(s.rpe).toBeNull();
    expect(s.weightKg).toBe(61.2349);
  });

  const FIELD_COLUMNS = { durationSeconds: 'duration_seconds', distanceMeters: 'distance_meters', resistance: 'resistance' } as const;
  const setRow = (id: number) =>
    sqlite
      .prepare(`SELECT ${Object.entries(FIELD_COLUMNS).map(([k, c]) => `${c} AS ${k}`).join(', ')} FROM sets WHERE id = ?`)
      .get(id);

  it.each(Object.keys(FIELD_COLUMNS) as (keyof typeof FIELD_COLUMNS)[])(
    'a negative %s is a 400 on POST and PATCH, and writes or changes nothing',
    async (field) => {
      const { weId } = await oneExercise();
      const set = (await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: weId, durationSeconds: 600, distanceMeters: 2000, resistance: 3 } })).json();
      const before = count('sets');
      const stored = setRow(set.id);
      const post = await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: weId, [field]: -1 } });
      expect(post.statusCode, `POST ${field}`).toBe(400);
      expect(count('sets')).toBe(before);
      for (const method of ['PATCH', 'PUT'] as const) {
        const res = await app.inject({ method, url: `/sets/${set.id}`, payload: { [field]: -0.5 } });
        expect(res.statusCode, `${method} ${field}`).toBe(400);
      }
      expect(setRow(set.id)).toEqual(stored);
    },
  );

  it.each(Object.keys(FIELD_COLUMNS) as (keyof typeof FIELD_COLUMNS)[])('%s accepts 0, a positive value and null', async (field) => {
    const { weId } = await oneExercise();
    const col = FIELD_COLUMNS[field];
    const read = (id: number) => (sqlite.prepare(`SELECT ${col} AS v FROM sets WHERE id = ?`).get(id) as { v: number | null }).v;
    const created = await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: weId, [field]: 0 } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as number;
    expect(read(id)).toBe(0);
    for (const value of [12, null, 0]) {
      const res = await app.inject({ method: 'PATCH', url: `/sets/${id}`, payload: { [field]: value } });
      expect(res.statusCode, `${field} ${value}`).toBe(200);
      expect(read(id)).toBe(value);
    }
    const nullCreate = await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: weId, [field]: null } });
    expect(nullCreate.statusCode).toBe(201);
  });

  it('a normal cardio set (30 min, 5 km, resistance 6) saves and reads back unchanged', async () => {
    const { weId } = await oneExercise();
    const payload = { workoutExerciseId: weId, durationSeconds: 1800, distanceMeters: 5000, resistance: 6 };
    const res = await app.inject({ method: 'POST', url: '/sets', payload });
    expect(res.statusCode).toBe(201);
    expect(setRow(res.json().id)).toEqual({ durationSeconds: 1800, distanceMeters: 5000, resistance: 6 });
    const patched = await app.inject({ method: 'PATCH', url: `/sets/${res.json().id}`, payload: { durationSeconds: 1860, completed: true } });
    expect(patched.statusCode).toBe(200);
    expect(setRow(res.json().id)).toEqual({ durationSeconds: 1860, distanceMeters: 5000, resistance: 6 });
  });

  it('PATCH cannot move a set to another exercise', async () => {
    const a = await oneExercise();
    const b = await oneExercise();
    const set = (await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: a.weId, reps: 5, weightKg: 60 } })).json();
    const res = await app.inject({ method: 'PATCH', url: `/sets/${set.id}`, payload: { workoutExerciseId: b.weId, reps: 6 } });
    expect(res.statusCode).toBe(200);
    expect((await getWorkout(a.workoutId)).exercises[0].sets.map(s => s.reps)).toEqual([6]);
    expect((await getWorkout(b.workoutId)).exercises[0].sets).toEqual([]);
  });

  it('PATCH on an unknown set is a 404; a fractional rep count is a 400 and changes nothing', async () => {
    const { workoutId, weId } = await oneExercise();
    const set = (await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: weId, reps: 8, weightKg: 40 } })).json();
    expect((await app.inject({ method: 'PATCH', url: '/sets/999999', payload: { reps: 1 } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `/sets/${set.id}`, payload: { reps: 8.5 } })).statusCode).toBe(400);
    expect((await getWorkout(workoutId)).exercises[0].sets[0].reps).toBe(8);
  });

  it('DELETE /sets/:id removes that set only', async () => {
    const { workoutId, weId } = await oneExercise();
    const ids: number[] = [];
    for (const reps of [10, 9, 8]) {
      ids.push((await app.inject({ method: 'POST', url: '/sets', payload: { workoutExerciseId: weId, reps, weightKg: 30 } })).json().id);
    }
    expect((await app.inject({ method: 'DELETE', url: `/sets/${ids[1]}` })).statusCode).toBe(204);
    expect((await getWorkout(workoutId)).exercises[0].sets.map(s => s.reps)).toEqual([10, 8]);
  });

  it('POST /workout-exercises/:id/sets adds a set to that exercise; an unknown exercise is a 409', async () => {
    const { workoutId, weId } = await oneExercise();
    const res = await app.inject({ method: 'POST', url: `/workout-exercises/${weId}/sets`, payload: { reps: 12, weightKg: 25, isWarmup: true } });
    expect(res.statusCode).toBe(201);
    const s = (await getWorkout(workoutId)).exercises[0].sets[0];
    expect([s.reps, s.weightKg, !!s.isWarmup]).toEqual([12, 25, true]);
    const missing = await app.inject({ method: 'POST', url: '/workout-exercises/999999/sets', payload: { reps: 1 } });
    expect(missing.statusCode).toBe(409);
  });

  it('POST /workout-exercises links an exercise; an unknown workout or exercise is a 409', async () => {
    const w = (await app.inject({ method: 'POST', url: '/workouts', payload: { date: '2026-04-02' } })).json();
    const ok = await app.inject({ method: 'POST', url: '/workout-exercises', payload: { workoutId: w.id, exerciseId: ex.row, displayOrder: 2 } });
    expect(ok.statusCode).toBe(201);
    expect((await getWorkout(w.id)).exercises.map(e => [e.exerciseId, e.displayOrder])).toEqual([[ex.row, 2]]);
    for (const payload of [{ workoutId: 999_999, exerciseId: ex.row }, { workoutId: w.id, exerciseId: 999_999 }]) {
      const res = await app.inject({ method: 'POST', url: '/workout-exercises', payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(409);
    }
    expect((await getWorkout(w.id)).exercises).toHaveLength(1);
  });
});
