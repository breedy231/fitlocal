// POST /programs/import-json (spec 64): validated like the routine import, and
// all-or-nothing. Schema comes from migrate.ts on a throwaway DATABASE_PATH.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

// Name that makes fuzzyMatchExercise throw; null means "behave like the real one".
const mocks = vi.hoisted(() => ({ throwOnName: null as string | null }));

vi.mock('../lib/exercise-name-match.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/exercise-name-match.js')>();
  return {
    ...actual,
    fuzzyMatchExercise: (name: string, candidates: Parameters<typeof actual.fuzzyMatchExercise>[1]) => {
      if (mocks.throwOnName !== null && name === mocks.throwOnName) throw new Error('boom');
      return actual.fuzzyMatchExercise(name, candidates);
    },
  };
});

const TMP_DB = path.join(os.tmpdir(), `fitlocal-programs-import-json-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  const { applyErrorHandler } = await import('../lib/http.js');
  const { programRoutes } = await import('./programs.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(programRoutes);
  await app.ready();
});

beforeEach(() => {
  mocks.throwOnName = null;
  // programs cascade to days and exercises.
  for (const table of ['programs', 'exercises']) {
    sqlite.prepare(`DELETE FROM ${table}`).run();
  }
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

function count(table: string): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function importJson(payload: unknown) {
  return app.inject({ method: 'POST', url: '/programs/import-json', payload: payload as object });
}

const twoDays = {
  name: 'Test Split',
  days: [
    {
      name: 'Day A',
      exercises: [
        { name: 'Bench Press', sets: 4, reps: '6-8', restSeconds: 120 },
        { name: 'Zzyzx Made-Up Lift', sets: 3, reps: '10' },
      ],
    },
    { name: 'Day B', exercises: [{ name: 'Bench Press', sets: 3, reps: '8' }] },
  ],
};

describe('POST /programs/import-json', () => {
  it('imports a valid two-day file and keeps order and exercise links', async () => {
    const benchId = Number(
      sqlite.prepare(`INSERT INTO exercises (name) VALUES ('Bench Press')`).run().lastInsertRowid,
    );

    const res = await importJson(twoDays);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ name: 'Test Split', daysImported: 2, exercisesImported: 3 });

    const got = (await app.inject({ method: 'GET', url: `/programs/${body.id}` })).json();
    expect(got.days.map((d: { name: string }) => d.name)).toEqual(['Day A', 'Day B']);
    const [a, b] = got.days;
    expect(a.exercises.map((e: { exerciseName: string }) => e.exerciseName)).toEqual(['Bench Press', 'Zzyzx Made-Up Lift']);
    expect(a.exercises[0]).toMatchObject({ exerciseId: benchId, targetSets: 4, targetReps: '6-8', restSeconds: 120 });
    expect(a.exercises[1].exerciseId).toBeNull();
    expect(b.exercises[0].exerciseId).toBe(benchId);
  });

  it('imports its own export back, null targets included', async () => {
    const first = await importJson({ name: 'Round Trip', days: [{ name: 'Day A', exercises: [{ name: 'Squat' }] }] });
    expect(first.statusCode).toBe(201);
    const exported = (await app.inject({ method: 'GET', url: `/programs/${first.json().id}/export` })).json();
    expect(exported.days[0].exercises[0]).toMatchObject({ sets: null, reps: null, restSeconds: null });

    const again = await importJson(exported);
    expect(again.statusCode).toBe(201);
    expect(again.json()).toMatchObject({ daysImported: 1, exercisesImported: 1 });
  });

  it('stores the trimmed program name', async () => {
    const res = await importJson({ ...twoDays, name: '  Padded  ' });
    expect(res.statusCode).toBe(201);
    expect(res.json().name).toBe('Padded');
    const row = sqlite.prepare('SELECT name FROM programs').get() as { name: string };
    expect(row.name).toBe('Padded');
  });

  it('answers 400 and writes nothing when a later day has an exercise without a name', async () => {
    const res = await importJson({
      name: 'Bad',
      days: [
        { name: 'Day A', exercises: [{ name: 'Bench Press' }] },
        { name: 'Day B', exercises: [{ sets: 3 }] },
      ],
    });
    expect(res.statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/programs' })).json()).toEqual([]);
    expect(count('program_days')).toBe(0);
    expect(count('program_exercises')).toBe(0);
  });

  it('rejects a non-string exercise name', async () => {
    const res = await importJson({ name: 'Bad', days: [{ exercises: [{ name: { x: 1 } }] }] });
    expect(res.statusCode).toBe(400);
    expect(count('programs')).toBe(0);
  });

  it.each([
    ['blank program name', { name: '   ', days: [{ exercises: [] }] }],
    ['empty exercise name', { name: 'P', days: [{ exercises: [{ name: '' }] }] }],
    ['blank exercise name', { name: 'P', days: [{ exercises: [{ name: '  ' }] }] }],
    ['sets of 0', { name: 'P', days: [{ exercises: [{ name: 'Squat', sets: 0 }] }] }],
    ['negative restSeconds', { name: 'P', days: [{ exercises: [{ name: 'Squat', restSeconds: -1 }] }] }],
    ['exercises not an array', { name: 'P', days: [{ exercises: 'Squat' }] }],
    ['day not an object', { name: 'P', days: ['Day A'] }],
  ])('answers 400 for %s', async (_label, payload) => {
    const res = await importJson(payload);
    expect(res.statusCode).toBe(400);
    expect(count('programs')).toBe(0);
  });

  it('accepts unknown fields at every level', async () => {
    const res = await importJson({
      version: 1,
      kind: 'program',
      extra: { anything: true },
      name: 'Extras',
      days: [{ name: 'Day A', futureField: 1, exercises: [{ name: 'Squat', sets: 3, reps: '5', tempo: '3-1-1' }] }],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ daysImported: 1, exercisesImported: 1 });
  });

  it('accepts a day with no exercises', async () => {
    const res = await importJson({ name: 'Rest', days: [{ name: 'Rest day' }] });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ daysImported: 1, exercisesImported: 0 });
  });
});

describe('POST /programs/import-json atomicity', () => {
  it('leaves no rows when matching throws on the second day', async () => {
    mocks.throwOnName = 'Explodes On Match';
    const res = await importJson({
      name: 'Half Program',
      days: [
        { name: 'Day A', exercises: [{ name: 'Bench Press' }, { name: 'Squat' }] },
        { name: 'Day B', exercises: [{ name: 'Explodes On Match' }] },
      ],
    });
    expect(res.statusCode).toBe(500);
    expect(count('programs')).toBe(0);
    expect(count('program_days')).toBe(0);
    expect(count('program_exercises')).toBe(0);
  });
});

describe('POST /programs/import-json restSeconds (spec 75)', () => {
  it('keeps restSeconds 0, 90 and null as given, and exports them back', async () => {
    const res = await importJson({
      name: 'Rest Values',
      days: [{
        name: 'Day A',
        exercises: [
          { name: 'Rest Zero', restSeconds: 0 },
          { name: 'Rest Ninety', restSeconds: 90 },
          { name: 'Rest Null', restSeconds: null },
        ],
      }],
    });
    expect(res.statusCode).toBe(201);
    const id = res.json().id;

    const rows = sqlite
      .prepare('SELECT rest_seconds AS r FROM program_exercises ORDER BY display_order')
      .all() as { r: number | null }[];
    expect(rows.map((r) => r.r)).toEqual([0, 90, null]);

    const exported = (await app.inject({ method: 'GET', url: `/programs/${id}/export` })).json();
    expect(exported.days[0].exercises.map((e: { restSeconds: number | null }) => e.restSeconds)).toEqual([0, 90, null]);
  });
});

describe('GET /programs/:id routes reject a non-numeric id (spec 75)', () => {
  it('answers 400 for abc and 3abc, on the program and its export', async () => {
    for (const suffix of ['', '/export']) {
      for (const bad of ['abc', '3abc']) {
        const res = await app.inject({ method: 'GET', url: `/programs/${bad}${suffix}` });
        expect(res.statusCode, `${bad}${suffix}`).toBe(400);
      }
    }
  });

  it('still answers 200 for an existing id and 404 for a missing one', async () => {
    const id = (await importJson(twoDays)).json().id;
    for (const suffix of ['', '/export']) {
      expect((await app.inject({ method: 'GET', url: `/programs/${id}${suffix}` })).statusCode, suffix).toBe(200);
      expect((await app.inject({ method: 'GET', url: `/programs/999999${suffix}` })).statusCode, suffix).toBe(404);
    }
  });
});
