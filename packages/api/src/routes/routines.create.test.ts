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
