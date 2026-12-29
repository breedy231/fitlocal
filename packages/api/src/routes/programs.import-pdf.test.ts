// POST /programs/import-pdf: a failed import says why and leaves nothing behind.
// lib/pdf-parser.js is mocked so these tests don't need the pdftotext command.
// Schema comes from migrate.ts on a throwaway DATABASE_PATH.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ParsedProgram } from '../lib/pdf-parser.js';

const mocks = vi.hoisted(() => ({
  parse: null as null | (() => unknown),
}));

vi.mock('../lib/pdf-parser.js', () => ({
  parseMASPdf: () => {
    if (!mocks.parse) throw new Error('test did not set mocks.parse');
    return mocks.parse();
  },
}));

const TMP_DB = path.join(os.tmpdir(), `fitlocal-programs-import-pdf-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  const { applyErrorHandler } = await import('../lib/http.js');
  const { programRoutes } = await import('./programs.js');
  app = Fastify();
  // Same raw-binary parser server.ts registers.
  app.addContentTypeParser('application/pdf', { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });
  applyErrorHandler(app);
  await app.register(programRoutes);
  await app.ready();
});

beforeEach(() => {
  mocks.parse = null;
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

function importPdf(bytes = 200) {
  return app.inject({
    method: 'POST',
    url: '/programs/import-pdf',
    headers: { 'content-type': 'application/pdf' },
    payload: Buffer.alloc(bytes, 1),
  });
}

function parsedProgram(): ParsedProgram {
  return {
    name: 'PDF Split',
    description: null,
    daysPerWeek: null,
    durationWeeks: 8,
    source: null,
    days: [
      {
        name: 'Day 1',
        musclesFocus: 'Chest',
        exercises: [
          { name: 'Bench Press', sets: 4, reps: '6-8', restSeconds: 120, notes: null },
          { name: 'Zzyzx Made-Up Lift', sets: 3, reps: '10', restSeconds: null, notes: null },
        ],
      },
      { name: 'Day 2', musclesFocus: null, exercises: [{ name: 'Squat', sets: 3, reps: '5', restSeconds: 180, notes: null }] },
    ],
  };
}

function expectNothingWritten() {
  expect(count('programs')).toBe(0);
  expect(count('program_days')).toBe(0);
  expect(count('program_exercises')).toBe(0);
}

describe('POST /programs/import-pdf', () => {
  it('answers 503 and points to Import JSON when pdftotext is not installed', async () => {
    mocks.parse = () => {
      throw Object.assign(new Error('Command failed: pdftotext\n/bin/sh: pdftotext: command not found'), { status: 127 });
    };
    const res = await importPdf();
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "PDF import isn't available on this server. Use Import JSON." });
    expectNothingWritten();
  });

  it('answers 400 "Couldn\'t read that PDF" for any other parser error', async () => {
    mocks.parse = () => {
      throw Object.assign(new Error('Command failed: pdftotext\nSyntax Error: Couldn\'t read xref table'), { status: 1 });
    };
    const res = await importPdf();
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "Couldn't read that PDF" });
    expectNothingWritten();
  });

  it('answers 400 for an error that carries no exit status', async () => {
    mocks.parse = () => { throw new Error('boom'); };
    const res = await importPdf();
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "Couldn't read that PDF" });
  });

  it('answers 400 for a body too small to be a PDF without calling the parser', async () => {
    const res = await importPdf(10);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'Invalid PDF data' });
  });

  it('answers 400 when the PDF has no workout days', async () => {
    mocks.parse = () => ({ ...parsedProgram(), days: [] });
    const res = await importPdf();
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'No workout days found in PDF' });
    expectNothingWritten();
  });

  it('leaves no program, day or exercise row when a later exercise has no name', async () => {
    const bad = parsedProgram();
    // The second exercise of the first day has no name; the first day's rows are
    // already written by then, so only a rollback leaves the tables empty.
    (bad.days[0].exercises[1] as { name: unknown }).name = null;
    mocks.parse = () => bad;
    const res = await importPdf();
    expect(res.statusCode).toBe(500); // the insert throws; applyErrorHandler answers 500
    expectNothingWritten();
  });

  it('imports a good parse with 201 and today\'s response shape', async () => {
    const benchId = Number(
      sqlite.prepare(`INSERT INTO exercises (name) VALUES ('Bench Press')`).run().lastInsertRowid,
    );
    mocks.parse = parsedProgram;
    const res = await importPdf();
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toEqual({
      id: expect.any(Number),
      name: 'PDF Split',
      daysImported: 2,
      exercisesImported: 3,
      days: [
        { name: 'Day 1', musclesFocus: 'Chest', exerciseCount: 2 },
        { name: 'Day 2', musclesFocus: null, exerciseCount: 1 },
      ],
    });

    const got = (await app.inject({ method: 'GET', url: `/programs/${body.id}` })).json();
    expect(got).toMatchObject({ daysPerWeek: 2, durationWeeks: 8, source: 'muscleandstrength.com' });
    expect(got.days.map((d: { name: string }) => d.name)).toEqual(['Day 1', 'Day 2']);
    expect(got.days[0].exercises[0]).toMatchObject({ exerciseName: 'Bench Press', targetSets: 4, targetReps: '6-8', restSeconds: 120 });
    expect(got.days[0].exercises[0].exerciseId).toBe(benchId);
    expect(got.days[0].exercises[1].exerciseName).toBe('Zzyzx Made-Up Lift');
    expect(got.days[1].exercises[0].exerciseName).toBe('Squat');
  });
});

describe('POST /programs/import-pdf body limit', () => {
  it('uses the server default instead of a route-level override', () => {
    // Route options are visible to onRoute hooks; register a fresh instance to read them.
    const seen: Array<number | undefined> = [];
    const probe = Fastify();
    probe.addHook('onRoute', (route) => {
      if (route.url === '/programs/import-pdf') seen.push(route.bodyLimit);
    });
    return import('./programs.js').then(async ({ programRoutes }) => {
      await probe.register(programRoutes);
      await probe.ready();
      await probe.close();
      expect(seen).toEqual([undefined]);
    });
  });
});
