// Spec 24: the exercise list columns (primary_muscles, secondary_muscles,
// equipment) read tolerantly through Drizzle, so one bad row can't 500 the
// catalog, a single exercise, a PUT that already committed, or an import.
// Schema comes from migrate.ts on a throwaway DATABASE_PATH.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-jsoncols-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let badId: number;
let goodId: number;
let nullId: number;

const BAD_NAME = 'JsonCols Bad Row';

interface Row {
  id: number;
  name: string;
  primaryMuscles: unknown;
  secondaryMuscles: unknown;
  equipment: unknown;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const dbMod = await import('../db.js');
  sqlite = dbMod.sqlite;
  const ins = sqlite.prepare(
    'INSERT INTO exercises (name, primary_muscles, secondary_muscles, equipment) VALUES (?, ?, ?, ?)'
  );
  goodId = Number(ins.run('JsonCols Good Row', '["chest","triceps"]', '[]', '["barbell"]').lastInsertRowid);
  nullId = Number(ins.run('JsonCols Null Row', null, null, null).lastInsertRowid);

  const { applyErrorHandler } = await import('../lib/http.js');
  const { exerciseRoutes } = await import('./exercises.js');
  const { reportRoutes } = await import('./reports.js');
  const { importRoutes } = await import('./import.js');
  app = Fastify();
  applyErrorHandler(app);
  app.addContentTypeParser('text/plain', { parseAs: 'string' }, (_req, body, done) => done(null, body));
  await app.register(exerciseRoutes);
  await app.register(reportRoutes);
  await app.register(importRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

const stored = (id: number) =>
  sqlite.prepare('SELECT primary_muscles AS p, secondary_muscles AS s, equipment AS e, rest_seconds AS r FROM exercises WHERE id = ?').get(id) as
    { p: string | null; s: string | null; e: string | null; r: number | null };

describe('a malformed row reads tolerantly', () => {
  // Only this block sees the bad row: while it exists the unfixed code 500s
  // every catalog read, which would also fail the shape pins below.
  beforeAll(() => {
    badId = Number(
      sqlite
        .prepare('INSERT INTO exercises (name, primary_muscles, secondary_muscles, equipment) VALUES (?, ?, ?, ?)')
        .run(BAD_NAME, '{bad', '"chest"', '[1,"barbell"]').lastInsertRowid
    );
  });
  afterAll(() => {
    sqlite.prepare('DELETE FROM exercises WHERE id = ?').run(badId);
  });

  const tolerant = { primaryMuscles: [], secondaryMuscles: [], equipment: ['barbell'] };

  it('GET /exercises is 200 and the bad row reads as unknown', async () => {
    const res = await app.inject({ method: 'GET', url: '/exercises' });
    expect(res.statusCode).toBe(200);
    const rows = res.json() as Row[];
    expect(rows.find(r => r.id === badId)).toMatchObject(tolerant);
  });

  it('GET /exercises/search is 200 with the same values', async () => {
    const res = await app.inject({ method: 'GET', url: `/exercises/search?q=${encodeURIComponent(BAD_NAME)}` });
    expect(res.statusCode).toBe(200);
    expect((res.json() as Row[])[0]).toMatchObject(tolerant);
  });

  it('GET /exercises/:id and /progression are 200', async () => {
    const one = await app.inject({ method: 'GET', url: `/exercises/${badId}` });
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject(tolerant);
    const prog = await app.inject({ method: 'GET', url: `/exercises/${badId}/progression` });
    expect(prog.statusCode).toBe(200);
  });

  it('PUT /exercises/:id is 200 and stores the update', async () => {
    const res = await app.inject({ method: 'PUT', url: `/exercises/${badId}`, payload: { restSeconds: 90 } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ restSeconds: 90, ...tolerant });
    expect(stored(badId).r).toBe(90);
  });

  it('report endpoints that look the exercise up are 200', async () => {
    const a = await app.inject({ method: 'GET', url: `/reports/exercise-progression?exerciseId=${badId}` });
    expect(a.statusCode).toBe(200);
    const b = await app.inject({ method: 'GET', url: `/reports/exercise-1rm-history?exerciseId=${badId}` });
    expect(b.statusCode).toBe(200);
  });

  it('POST /import/fitbod succeeds (201) while the bad row exists', async () => {
    const csv = [
      'Date,Exercise,Reps,Weight(kg),Duration(s),Distance(m),Incline,Resistance,isWarmup,Note,multiplier',
      '2026-01-05 10:00:00 +0000,JsonCols Imported Lift,5,60,0,0,0,0,false,,1',
    ].join('\n');
    const res = await app.inject({
      method: 'POST', url: '/import/fitbod', payload: csv, headers: { 'content-type': 'text/plain' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ workoutsCreated: 1 });
  });
});

describe('row shapes are unchanged', () => {
  it('a good row returns its exact arrays from list, search and by id', async () => {
    const want = { primaryMuscles: ['chest', 'triceps'], secondaryMuscles: [], equipment: ['barbell'] };
    const list = (await app.inject({ method: 'GET', url: '/exercises' })).json() as Row[];
    expect(list.find(r => r.id === goodId)).toMatchObject(want);
    const search = (await app.inject({ method: 'GET', url: '/exercises/search?q=JsonCols%20Good' })).json() as Row[];
    expect(search[0]).toMatchObject(want);
    const one = (await app.inject({ method: 'GET', url: `/exercises/${goodId}` })).json();
    expect(one).toMatchObject(want);
  });

  it('SQL NULL columns read null, and the key set is unchanged', async () => {
    const row = (await app.inject({ method: 'GET', url: `/exercises/${nullId}` })).json() as Row;
    expect(row.primaryMuscles).toBeNull();
    expect(row.secondaryMuscles).toBeNull();
    expect(row.equipment).toBeNull();
    expect(Object.keys(row).sort()).toEqual(
      ['description', 'equipment', 'id', 'imageUrl', 'movementType', 'name', 'primaryMuscles', 'restSeconds', 'secondaryMuscles', 'wgerId'].sort()
    );
  });

  it('POST stores the same text as before and returns arrays (201)', async () => {
    const res = await app.inject({
      method: 'POST', url: '/exercises',
      payload: { name: 'JsonCols Created', primaryMuscles: ['chest'], equipment: ['barbell'] },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as Row;
    expect(body.primaryMuscles).toEqual(['chest']);
    expect(body.secondaryMuscles).toEqual([]);
    expect(body.equipment).toEqual(['barbell']);
    expect(stored(body.id)).toMatchObject({ p: '["chest"]', s: '[]', e: '["barbell"]' });
  });

  it('PUT stores arrays as JSON text and null as SQL NULL', async () => {
    const created = (await app.inject({ method: 'POST', url: '/exercises', payload: { name: 'JsonCols Put', equipment: ['cable'] } })).json() as Row;
    const a = await app.inject({ method: 'PUT', url: `/exercises/${created.id}`, payload: { primaryMuscles: ['back'] } });
    expect(a.statusCode).toBe(200);
    expect(stored(created.id).p).toBe('["back"]');
    const b = await app.inject({ method: 'PUT', url: `/exercises/${created.id}`, payload: { equipment: null } });
    expect(b.statusCode).toBe(200);
    expect(stored(created.id).e).toBeNull();
    expect((b.json() as Row).equipment).toBeNull();
    const again = (await app.inject({ method: 'GET', url: `/exercises/${created.id}` })).json() as Row;
    expect(again.equipment).toBeNull();
  });
});

describe('GET /exercises/:id routes reject a non-numeric id (spec 75)', () => {
  const suffixes = ['', '/progression', '/last-performance'];

  it('answers 400 for abc and 3abc on every id route', async () => {
    for (const suffix of suffixes) {
      for (const bad of ['abc', '3abc']) {
        const res = await app.inject({ method: 'GET', url: `/exercises/${bad}${suffix}` });
        expect(res.statusCode, `${bad}${suffix}`).toBe(400);
      }
    }
  });

  it('still answers 200 for an existing id and 404 for a missing one', async () => {
    for (const suffix of suffixes) {
      const ok = await app.inject({ method: 'GET', url: `/exercises/${goodId}${suffix}` });
      expect(ok.statusCode, suffix).toBe(200);
    }
    for (const suffix of ['', '/progression']) {
      const missing = await app.inject({ method: 'GET', url: `/exercises/999999${suffix}` });
      expect(missing.statusCode, suffix).toBe(404);
    }
  });
});
