// Routine JSON export / import (spec 02), end to end through the real routes.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH (CLAUDE.md), never
// the dev or production DB.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-routine-io-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let benchId: number;
let rowId: number;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const dbMod = await import('../db.js');
  sqlite = dbMod.sqlite;
  benchId = Number(sqlite.prepare('INSERT INTO exercises (name) VALUES (?)').run('RtnIO Bench Press').lastInsertRowid);
  rowId = Number(sqlite.prepare('INSERT INTO exercises (name) VALUES (?)').run('RtnIO Dumbbell Row').lastInsertRowid);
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

async function createFromText(name: string, text: string) {
  const res = await app.inject({ method: 'POST', url: '/routines', payload: { name, text } });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: number };
}

const importJson = (payload: unknown) =>
  app.inject({ method: 'POST', url: '/routines/import-json', payload: payload as object });

function storedExercises(id: number) {
  const row = sqlite.prepare('SELECT exercises FROM routines WHERE id = ?').get(id) as { exercises: string };
  return JSON.parse(row.exercises) as { exerciseName: string; exerciseId: number | null; targetSets: number; targetReps: string }[];
}

describe('GET /routines/:id/export', () => {
  it('exports name and exercises without exerciseId', async () => {
    const { id } = await createFromText('Push Day', '4x8 RtnIO Bench Press\nZzyzx Unmatched Lift 2x15');
    const res = await app.inject({ method: 'GET', url: `/routines/${id}/export` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      version: 1,
      kind: 'routine',
      name: 'Push Day',
      exercises: [
        { name: 'RtnIO Bench Press', sets: 4, reps: '8' },
        { name: 'Zzyzx Unmatched Lift', sets: 2, reps: '15' },
      ],
    });
    expect(res.body).not.toContain('exerciseId');
  });

  it('sets a sanitized attachment filename', async () => {
    const { id } = await createFromText('Upper / Lower: A+B', 'RtnIO Bench Press');
    const res = await app.inject({ method: 'GET', url: `/routines/${id}/export` });
    expect(res.headers['content-disposition']).toBe('attachment; filename="Upper___Lower__A_B.json"');
  });

  it('404s for a missing routine', async () => {
    const res = await app.inject({ method: 'GET', url: '/routines/999999/export' });
    expect(res.statusCode).toBe(404);
  });

  it('400s for a non-numeric id', async () => {
    const res = await app.inject({ method: 'GET', url: '/routines/abc/export' });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /routines/import-json', () => {
  it('imports, matches exercises, and reports the count', async () => {
    const res = await importJson({
      version: 1,
      kind: 'routine',
      name: 'Imported Pull',
      exercises: [
        { name: 'RtnIO Dumbbell Row', sets: 5, reps: '6-8' },
        { name: 'Zzyzx Unmatched Lift', sets: 2, reps: '12' },
      ],
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toEqual({ id: expect.any(Number), name: 'Imported Pull', exercisesImported: 2 });
    expect(storedExercises(body.id)).toEqual([
      { exerciseName: 'RtnIO Dumbbell Row', exerciseId: rowId, targetSets: 5, targetReps: '6-8' },
      { exerciseName: 'Zzyzx Unmatched Lift', exerciseId: null, targetSets: 2, targetReps: '12' },
    ]);
  });

  it('fuzzy-matches like routine-from-text: a matched exercise takes the local name', async () => {
    const res = await importJson({ name: 'Fuzzy', exercises: [{ name: 'rtnio bench presses' }] });
    expect(res.statusCode).toBe(201);
    const [ex] = storedExercises(res.json().id);
    expect(ex.exerciseId).toBe(benchId);
    expect(ex.exerciseName).toBe('RtnIO Bench Press');
  });

  it('defaults missing sets/reps to 3 x "10", same as POST /routines for a bare name', async () => {
    const fromText = await createFromText('Bare', 'Zzyzx Bare Lift');
    const imported = await importJson({ name: 'Bare', exercises: [{ name: 'Zzyzx Bare Lift' }] });
    expect(imported.statusCode).toBe(201);
    const [a] = storedExercises(fromText.id);
    const [b] = storedExercises(imported.json().id);
    expect(b.targetSets).toBe(3);
    expect(b.targetReps).toBe('10');
    expect({ s: b.targetSets, r: b.targetReps }).toEqual({ s: a.targetSets, r: a.targetReps });
  });

  it('trims the routine name and exercise names', async () => {
    const res = await importJson({ name: '  Padded  ', exercises: [{ name: '  Zzyzx Padded Lift ' }] });
    expect(res.statusCode).toBe(201);
    expect(res.json().name).toBe('Padded');
    expect(storedExercises(res.json().id)[0].exerciseName).toBe('Zzyzx Padded Lift');
  });

  it('accepts a file with no version or kind', async () => {
    const res = await importJson({ name: 'Plain', exercises: [{ name: 'Zzyzx Plain Lift', sets: 1 }] });
    expect(res.statusCode).toBe(201);
  });

  it('tolerates unknown extra fields', async () => {
    const res = await importJson({
      version: 1, kind: 'routine', name: 'Extra', note: 'hi',
      exercises: [{ name: 'Zzyzx Extra Lift', notes: 'slow' }],
    });
    expect(res.statusCode).toBe(201);
  });

  it('rejects a program export with a clear message (400)', async () => {
    const res = await importJson({
      version: 1,
      name: 'Some Program',
      description: null,
      daysPerWeek: 3,
      days: [{ name: 'Day 1', exercises: [{ name: 'Bench Press', sets: 3, reps: '8' }] }],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/program/i);
  });

  it('rejects kind other than "routine" (400)', async () => {
    const res = await importJson({ kind: 'program', name: 'X', exercises: [{ name: 'Bench' }] });
    expect(res.statusCode).toBe(400);
  });

  it('rejects an unsupported version (400)', async () => {
    const res = await importJson({ version: 2, name: 'X', exercises: [{ name: 'Bench' }] });
    expect(res.statusCode).toBe(400);
  });

  it('rejects empty exercises (400)', async () => {
    const res = await importJson({ name: 'X', exercises: [] });
    expect(res.statusCode).toBe(400);
  });

  it.each([
    ['missing name', { exercises: [{ name: 'Bench' }] }],
    ['empty name', { name: '', exercises: [{ name: 'Bench' }] }],
    ['whitespace-only name', { name: '   ', exercises: [{ name: 'Bench' }] }],
    ['whitespace-only exercise name', { name: 'X', exercises: [{ name: '  ' }] }],
    ['blank reps', { name: 'X', exercises: [{ name: 'Bench', reps: '' }] }],
    ['array body', []],
    ['missing exercises', { name: 'X' }],
    ['exercise without name', { name: 'X', exercises: [{ sets: 3 }] }],
    ['exercise with empty name', { name: 'X', exercises: [{ name: '' }] }],
    ['sets of 0', { name: 'X', exercises: [{ name: 'Bench', sets: 0 }] }],
    ['fractional sets', { name: 'X', exercises: [{ name: 'Bench', sets: 2.5 }] }],
    ['non-numeric sets', { name: 'X', exercises: [{ name: 'Bench', sets: 'three' }] }],
    ['object reps', { name: 'X', exercises: [{ name: 'Bench', reps: { a: 1 } }] }],
  ])('rejects %s (400)', async (_label, payload) => {
    const res = await importJson(payload);
    expect(res.statusCode).toBe(400);
  });

  it('does not create a routine when rejected', async () => {
    const before = (sqlite.prepare('SELECT COUNT(*) AS n FROM routines').get() as { n: number }).n;
    await importJson({ name: 'X', exercises: [] });
    await importJson({ kind: 'program', name: 'X', exercises: [{ name: 'Bench' }] });
    const after = (sqlite.prepare('SELECT COUNT(*) AS n FROM routines').get() as { n: number }).n;
    expect(after).toBe(before);
  });
});

describe('round trip', () => {
  it('export then import lists the same names, sets, and reps in order', async () => {
    const { id } = await createFromText(
      'Round Trip',
      ['5x5 RtnIO Bench Press', 'Zzyzx Unmatched Lift 4x12', 'RtnIO Dumbbell Row', '3x12 Zzyzx Odd Reps'].join('\n'),
    );
    const exported = (await app.inject({ method: 'GET', url: `/routines/${id}/export` })).json();
    const imported = await importJson(exported);
    expect(imported.statusCode).toBe(201);
    const newId = imported.json().id as number;
    expect(newId).not.toBe(id);

    const original = (await app.inject({ method: 'GET', url: `/routines/${id}` })).json();
    const copy = (await app.inject({ method: 'GET', url: `/routines/${newId}` })).json();
    const shape = (r: { exercises: { exerciseName: string; targetSets: number; targetReps: string }[] }) =>
      r.exercises.map(e => [e.exerciseName, e.targetSets, e.targetReps]);
    expect(shape(copy)).toEqual(shape(original));
    expect(copy.name).toBe('Round Trip');
    // And a second export is identical to the first.
    const reExported = (await app.inject({ method: 'GET', url: `/routines/${newId}/export` })).json();
    expect(reExported).toEqual(exported);
  });
});
