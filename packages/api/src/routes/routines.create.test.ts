// POST /routines must reject text that parses to zero exercises (spec 04), and
// old zero-exercise routines must stay readable.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH (CLAUDE.md), never
// the dev or production DB.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-routines-create-${randomUUID()}.db`);
const EMPTY_MSG = 'A routine needs at least one exercise. Put one exercise name per line.';

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;

const routineCount = () => (sqlite.prepare('SELECT COUNT(*) AS n FROM routines').get() as { n: number }).n;
const create = (text: string) => app.inject({ method: 'POST', url: '/routines', payload: { name: 'Test', text } });

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  const { applyErrorHandler } = await import('../lib/http.js');
  const { routineRoutes } = await import('./routines.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(routineRoutes);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  sqlite.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TMP_DB + suffix, { force: true });
});

describe('POST /routines with no exercises', () => {
  it.each([
    ['a lone newline', '\n'],
    ['spaces', '   '],
    ['mixed blank lines', '\n\n \t \n'],
    ['CRLF', '\r\n'],
  ])('rejects %s with 400 and saves nothing', async (_label, text) => {
    const before = routineCount();
    const res = await create(text);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe(EMPTY_MSG);
    expect(routineCount()).toBe(before);
  });

  it('still rejects empty text with a 400 (schema)', async () => {
    const before = routineCount();
    const res = await create('');
    expect(res.statusCode).toBe(400);
    expect(routineCount()).toBe(before);
  });
});

describe('POST /routines with exercises', () => {
  it('a bare name gets the default 3 x 10', async () => {
    const res = await create('Bench Press');
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.exercises).toHaveLength(1);
    expect(body.exercises[0]).toMatchObject({ targetSets: 3, targetReps: '10' });
  });

  it('ignores blank lines between exercises and keeps order', async () => {
    const res = await create('\n\nBench Press\n\n3x8 Squat\n');
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.exercises).toHaveLength(2);
    expect(body.exercises[0].exerciseName.toLowerCase()).toContain('bench');
    expect(body.exercises[1]).toMatchObject({ targetSets: 3, targetReps: '8' });
    expect(body.exercises[1].exerciseName.toLowerCase()).toContain('squat');
  });
});

describe('POST /routines reads common set lines (a06)', () => {
  // The test DB has no exercises, so names come back exactly as parsed.
  const parse = async (text: string) => {
    const res = await create(text);
    expect(res.statusCode).toBe(201);
    return res.json().exercises as { exerciseName: string; targetSets: number; targetReps: string }[];
  };

  it.each([
    ['Bench Press 3x8-12', 'Bench Press', 3, '8-12'],
    ['3x8-12 Barbell Row', 'Barbell Row', 3, '8-12'],
    ['Bench Press 4x8 - 12', 'Bench Press', 4, '8-12'],
    ['4x8 – 12 Barbell Row', 'Barbell Row', 4, '8-12'],
    ['Bench Press 3x8–12', 'Bench Press', 3, '8-12'],
    ['Curl 3x10 reps', 'Curl', 3, '10'],
    ['3x10 reps Curl', 'Curl', 3, '10'],
    ['Lunge 3x10 each', 'Lunge', 3, '10 each'],
    ['3x10 each Lunge', 'Lunge', 3, '10 each'],
    ['Lunge 3x10 each side', 'Lunge', 3, '10 each side'],
    ['3x10 each side Lunge', 'Lunge', 3, '10 each side'],
    ['Lunge 3x10 reps each', 'Lunge', 3, '10 each'],
    ['Lunge 3x8-12 EACH Side', 'Lunge', 3, '8-12 each side'],
    ['Squat 3x5', 'Squat', 3, '5'],
    ['3×5 Squat', 'Squat', 3, '5'],
  ])('%s', async (line, name, sets, reps) => {
    const [ex] = await parse(line);
    expect(ex).toMatchObject({ exerciseName: name, targetSets: sets, targetReps: reps });
  });

  it.each([
    ['1. Squat', 'Squat'],
    ['12) Squat', 'Squat'],
    ['- Deadlift', 'Deadlift'],
    ['* Deadlift', 'Deadlift'],
    ['• Deadlift', 'Deadlift'],
  ])('strips the list marker from %s', async (line, name) => {
    const [ex] = await parse(line);
    expect(ex).toMatchObject({ exerciseName: name, targetSets: 3, targetReps: '10' });
  });

  it('strips a marker before a sets x reps line, in either order', async () => {
    const out = await parse('1. 3x8-12 Barbell Row\n2) Bench Press 4x6\n- Lunge 3x10 each');
    expect(out).toMatchObject([
      { exerciseName: 'Barbell Row', targetSets: 3, targetReps: '8-12' },
      { exerciseName: 'Bench Press', targetSets: 4, targetReps: '6' },
      { exerciseName: 'Lunge', targetSets: 3, targetReps: '10 each' },
    ]);
  });

  it.each(['1.5 Rep Squat', '90/90 Stretch', '-5 Squat', '123. Squat'])('leaves %s as written', async (line) => {
    const [ex] = await parse(line);
    expect(ex.exerciseName).toBe(line);
  });

  it('strips only one marker', async () => {
    const [ex] = await parse('- 1. Squat');
    expect(ex.exerciseName).toBe('1. Squat');
  });

  it('skips marker-only lines and keeps the rest', async () => {
    const out = await parse('-\n1.\n•\n* \nSquat');
    expect(out).toHaveLength(1);
    expect(out[0].exerciseName).toBe('Squat');
  });

  it.each(['-', '1.\n2)\n-\n*'])('answers the usual 400 when only markers remain (%j)', async (text) => {
    const before = routineCount();
    const res = await create(text);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe(EMPTY_MSG);
    expect(routineCount()).toBe(before);
  });

  it('keeps the 1 to 20 sets rule and message, quoting the line as typed', async () => {
    for (const line of ['Squat 0x8-12', '21x10 each Squat', '- 0x8-12 Squat']) {
      const res = await create(line);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe(`Sets must be between 1 and 20: "${line}"`);
    }
  });

  it.each(['3x10 reps', '3x10 each', '3x10 each side'])('a keyword is never the exercise name (%s)', async (line) => {
    const [ex] = await parse(line);
    expect(ex).toMatchObject({ exerciseName: line, targetSets: 3, targetReps: '10' });
  });
});

describe('POST /routines drops a stray separator from the name (a21)', () => {
  const parse = async (text: string) => {
    const res = await create(text);
    expect(res.statusCode).toBe(201);
    return res.json().exercises as { exerciseName: string; targetSets: number; targetReps: string }[];
  };

  it.each([
    ['Squat - 3x10', 'Squat', 3, '10'],
    ['Squat – 3x10', 'Squat', 3, '10'],
    ['Squat — 3x10', 'Squat', 3, '10'],
    ['Squat: 3x10', 'Squat', 3, '10'],
    ['Squat : 3x10', 'Squat', 3, '10'],
    ['Pull-Up - 3x8', 'Pull-Up', 3, '8'],
    ['3x10 - Squat', 'Squat', 3, '10'],
    ['3x10 – Squat', 'Squat', 3, '10'],
    ['3x10 — Squat', 'Squat', 3, '10'],
    ['3x10 : Squat', 'Squat', 3, '10'],
    ['3x8-12 – Squat', 'Squat', 3, '8-12'],
    ['3x10 - T-Bar Row', 'T-Bar Row', 3, '10'],
    ['Lunge - 3x10 each side', 'Lunge', 3, '10 each side'],
    ['1. Squat - 3x10', 'Squat', 3, '10'],
  ])('%s', async (line, name, sets, reps) => {
    const [ex] = await parse(line);
    expect(ex).toMatchObject({ exerciseName: name, targetSets: sets, targetReps: reps });
  });

  it.each([
    ['T-Bar Row 3x10', 'T-Bar Row'],
    ['3x10 T-Bar Row', 'T-Bar Row'],
    ['Pull-Up 3x8', 'Pull-Up'],
    ['3x8 Pull-Up', 'Pull-Up'],
    ['Squat- 3x10', 'Squat-'],
    ['3x10 -Squat', '-Squat'],
  ])('keeps the hyphen in %s', async (line, name) => {
    const [ex] = await parse(line);
    expect(ex.exerciseName).toBe(name);
  });

  it.each(['Squat -', 'Squat:', 'Squat –', 'Pull-Up -'])('a line with no sets x reps is saved as typed (%s)', async (line) => {
    const [ex] = await parse(line);
    expect(ex).toMatchObject({ exerciseName: line, targetSets: 3, targetReps: '10' });
  });

  it.each(['3x10 -', '3x10 :', '3x10 –', '3x10 - each'])('a name that is only a separator is a bare name (%s)', async (line) => {
    const [ex] = await parse(line);
    expect(ex).toMatchObject({ exerciseName: line, targetSets: 3, targetReps: '10' });
  });
});

describe('existing zero-exercise routines', () => {
  it('are still returned by GET /routines and GET /routines/:id', async () => {
    const id = Number(sqlite.prepare("INSERT INTO routines (name, exercises) VALUES ('Old empty', '[]')").run().lastInsertRowid);
    const list = await app.inject({ method: 'GET', url: '/routines' });
    expect(list.statusCode).toBe(200);
    expect(list.json().some((r: { id: number }) => r.id === id)).toBe(true);
    const one = await app.inject({ method: 'GET', url: `/routines/${id}` });
    expect(one.statusCode).toBe(200);
    expect(one.json().exercises).toEqual([]);
  });
});
