// Route tests for /injury (spec 67). The restriction filters what the generator
// may pick, so a wrong PUT or clear is a silent training bug. lib/injury.test.ts
// covers the classifier; this file covers the HTTP layer and the table.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH. All data is made up.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-injury-route-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let pressId: number;
let benchId: number;
let pullUpId: number;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const dbMod = await import('../db.js');
  sqlite = dbMod.sqlite;
  const { applyErrorHandler } = await import('../lib/http.js');
  const { injuryRoutes } = await import('./injury.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(injuryRoutes);
  await app.ready();
});

beforeEach(() => {
  sqlite.prepare('DELETE FROM injury_restrictions').run();
  sqlite.prepare('DELETE FROM exercises').run();
  const insert = sqlite.prepare('INSERT INTO exercises (name, equipment) VALUES (?, ?)');
  pressId = Number(insert.run('Barbell Overhead Press', '["barbell"]').lastInsertRowid);
  benchId = Number(insert.run('Dumbbell Bench Press', '["dumbbell"]').lastInsertRowid);
  pullUpId = Number(insert.run('Pull Up', '["bodyweight"]').lastInsertRowid);
});

afterAll(async () => {
  await app?.close();
  sqlite?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

function body(over: Record<string, unknown> = {}) {
  return {
    label: 'Left shoulder',
    notes: 'Physio says no loaded overhead',
    avoidPatterns: ['overhead'],
    avoidMuscles: [],
    avoidExerciseIds: [],
    allowExerciseIds: [],
    ...over,
  };
}

function draft(over: Record<string, unknown> = {}) {
  return {
    avoidPatterns: ['overhead'],
    avoidMuscles: [],
    avoidExerciseIds: [],
    allowExerciseIds: [],
    ...over,
  };
}

const put = (payload: unknown) => app.inject({ method: 'PUT', url: '/injury', payload: payload as object });
const rowCount = () => (sqlite.prepare('SELECT COUNT(*) AS n FROM injury_restrictions').get() as { n: number }).n;
const tableDump = () => JSON.stringify(sqlite.prepare('SELECT * FROM injury_restrictions ORDER BY id').all());
const excludedNames = (res: { json: () => { excluded: { name: string }[] } }) =>
  res.json().excluded.map(e => e.name);

describe('GET /injury', () => {
  it('is null with nothing active', async () => {
    const res = await app.inject({ method: 'GET', url: '/injury' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toBeNull();
  });
});

describe('PUT /injury', () => {
  it('creates a restriction and GET shows the same fields', async () => {
    const res = await put(body());
    expect(res.statusCode).toBe(200);
    const created = res.json();
    expect(created).toMatchObject({
      label: 'Left shoulder',
      notes: 'Physio says no loaded overhead',
      avoidPatterns: ['overhead'],
      avoidMuscles: [],
      avoidExerciseIds: [],
      allowExerciseIds: [],
    });
    expect(typeof created.id).toBe('number');
    expect(typeof created.startedAt).toBe('string');
    expect(created.startedAt.length).toBeGreaterThan(0);

    const got = await app.inject({ method: 'GET', url: '/injury' });
    expect(got.json()).toEqual(created);
  });

  it('updates the active row in place: same id and startedAt, one row', async () => {
    const first = (await put(body())).json();
    const second = (await put(body({ label: 'Right elbow', avoidPatterns: ['freeweight_push'] }))).json();
    expect(second.id).toBe(first.id);
    expect(second.startedAt).toBe(first.startedAt);
    expect(second.label).toBe('Right elbow');
    expect(second.avoidPatterns).toEqual(['freeweight_push']);
    expect(rowCount()).toBe(1);
    expect((await app.inject({ method: 'GET', url: '/injury' })).json()).toEqual(second);
  });

  it('stores null when notes is omitted', async () => {
    const payload: Record<string, unknown> = body();
    delete payload.notes;
    const res = await put(payload);
    expect(res.statusCode).toBe(200);
    expect(res.json().notes).toBeNull();
    const row = sqlite.prepare('SELECT notes FROM injury_restrictions').get() as { notes: string | null };
    expect(row.notes).toBeNull();
  });

  it('stores null when an update omits notes that were set before', async () => {
    await put(body());
    const payload: Record<string, unknown> = body({ label: 'Same injury' });
    delete payload.notes;
    expect((await put(payload)).json().notes).toBeNull();
  });

  it('accepts avoid/allow exercise ids and muscles', async () => {
    const res = await put(body({ avoidMuscles: ['chest'], avoidExerciseIds: [pullUpId], allowExerciseIds: [pressId] }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ avoidMuscles: ['chest'], avoidExerciseIds: [pullUpId], allowExerciseIds: [pressId] });
  });

  describe('rejects bad bodies with 400 and changes nothing', () => {
    const missing = (key: string) => {
      const b: Record<string, unknown> = body();
      delete b[key];
      return b;
    };
    const cases: [string, () => Record<string, unknown>][] = [
      ['unknown pattern', () => body({ avoidPatterns: ['nope'] })],
      ['unknown muscle', () => body({ avoidMuscles: ['pinky'] })],
      ['non-integer exercise id', () => body({ avoidExerciseIds: ['abc'] })],
      ['empty label', () => body({ label: '' })],
      ['missing label', () => missing('label')],
      ['missing avoidPatterns', () => missing('avoidPatterns')],
      ['missing avoidMuscles', () => missing('avoidMuscles')],
      ['missing avoidExerciseIds', () => missing('avoidExerciseIds')],
      ['missing allowExerciseIds', () => missing('allowExerciseIds')],
    ];

    it.each(cases)('%s, with nothing active', async (_name, make) => {
      const res = await put(make());
      expect(res.statusCode).toBe(400);
      expect(rowCount()).toBe(0);
    });

    it.each(cases)('%s, with a restriction active', async (_name, make) => {
      await put(body());
      const before = tableDump();
      const res = await put(make());
      expect(res.statusCode).toBe(400);
      expect(tableDump()).toBe(before);
    });
  });
});

// Spec 67 asked for 400 on an extra field, but Fastify's AJV strips unknown keys
// rather than rejecting them (repo-wide convention, see routes/sets.ts and the
// same note in equipment-profiles.test.ts). Pin that: 200, key not stored.
describe('PUT /injury with an extra field', () => {
  it('strips the unknown key rather than rejecting or storing it', async () => {
    const res = await put(body({ surprise: true }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).not.toHaveProperty('surprise');
    expect(rowCount()).toBe(1);
  });
});

describe('DELETE /injury', () => {
  it('clears the active restriction, keeps the row, and is idempotent', async () => {
    const created = (await put(body())).json();

    const res = await app.inject({ method: 'DELETE', url: '/injury' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ cleared: true });
    expect((await app.inject({ method: 'GET', url: '/injury' })).json()).toBeNull();

    const row = sqlite.prepare('SELECT id, cleared_at FROM injury_restrictions').get() as { id: number; cleared_at: string | null };
    expect(row.id).toBe(created.id);
    expect(row.cleared_at).not.toBeNull();
    expect(rowCount()).toBe(1);

    const again = await app.inject({ method: 'DELETE', url: '/injury' });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ cleared: true });
    expect(rowCount()).toBe(1);
  });

  it('is 200 when nothing was ever active', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/injury' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ cleared: true });
  });

  it('PUT after a clear creates a NEW active row and keeps the cleared one', async () => {
    const first = (await put(body())).json();
    await app.inject({ method: 'DELETE', url: '/injury' });
    const second = (await put(body({ label: 'New injury' }))).json();

    expect(second.id).not.toBe(first.id);
    expect(second.label).toBe('New injury');
    expect(rowCount()).toBe(2);
    const cleared = sqlite.prepare('SELECT COUNT(*) AS n FROM injury_restrictions WHERE cleared_at IS NOT NULL').get() as { n: number };
    expect(cleared.n).toBe(1);
    expect((await app.inject({ method: 'GET', url: '/injury' })).json().id).toBe(second.id);
  });
});

describe('GET /injury/preview', () => {
  it('is { excluded: [] } with nothing active', async () => {
    const res = await app.inject({ method: 'GET', url: '/injury/preview' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ excluded: [] });
  });

  it('lists what the active restriction removes, with a reason', async () => {
    await put(body());
    const res = await app.inject({ method: 'GET', url: '/injury/preview' });
    expect(res.statusCode).toBe(200);
    const { excluded } = res.json();
    expect(excluded).toEqual([{ id: pressId, name: 'Barbell Overhead Press', reasons: ['Overhead'] }]);
    expect(excludedNames(res)).not.toContain('Pull Up');
    expect(excludedNames(res)).not.toContain('Dumbbell Bench Press');
  });

  it('stops listing everything once the restriction is cleared', async () => {
    await put(body());
    await app.inject({ method: 'DELETE', url: '/injury' });
    const res = await app.inject({ method: 'GET', url: '/injury/preview' });
    expect(res.json()).toEqual({ excluded: [] });
  });
});

describe('POST /injury/preview', () => {
  const post = (payload: unknown) => app.inject({ method: 'POST', url: '/injury/preview', payload: payload as object });

  it('lists what a draft would remove without saving anything', async () => {
    const before = tableDump();
    const res = await post(draft());
    expect(res.statusCode).toBe(200);
    expect(res.json().excluded).toEqual([{ id: pressId, name: 'Barbell Overhead Press', reasons: ['Overhead'] }]);
    expect(excludedNames(res)).not.toContain('Pull Up');
    expect(tableDump()).toBe(before);
    expect(rowCount()).toBe(0);
    expect((await app.inject({ method: 'GET', url: '/injury' })).json()).toBeNull();
  });

  it('previews a draft independently of the saved restriction', async () => {
    await put(body());
    const before = tableDump();
    const res = await post(draft({ avoidPatterns: ['freeweight_push'] }));
    // The overhead press is a free-weight push too (barbell press); Pull Up is neither.
    expect(excludedNames(res)).toEqual(['Barbell Overhead Press', 'Dumbbell Bench Press']);
    expect(tableDump()).toBe(before);
  });

  it('is 400 when a list is missing', async () => {
    for (const key of ['avoidPatterns', 'avoidMuscles', 'avoidExerciseIds', 'allowExerciseIds']) {
      const b: Record<string, unknown> = draft();
      delete b[key];
      expect((await post(b)).statusCode, key).toBe(400);
    }
    expect(rowCount()).toBe(0);
  });

  it('is 400 for an unknown pattern', async () => {
    expect((await post(draft({ avoidPatterns: ['nope'] }))).statusCode).toBe(400);
  });
});

describe('allow / avoid precedence', () => {
  it('allowExerciseIds keeps an exercise a pattern would remove', async () => {
    await put(body({ allowExerciseIds: [pressId] }));
    const saved = await app.inject({ method: 'GET', url: '/injury/preview' });
    expect(excludedNames(saved)).not.toContain('Barbell Overhead Press');

    const viaDraft = await app.inject({
      method: 'POST', url: '/injury/preview', payload: draft({ allowExerciseIds: [pressId] }),
    });
    expect(excludedNames(viaDraft)).not.toContain('Barbell Overhead Press');
  });

  it('avoidExerciseIds wins over allowExerciseIds ("Avoided exercise")', async () => {
    await put(body({ avoidExerciseIds: [pressId], allowExerciseIds: [pressId] }));
    const saved = await app.inject({ method: 'GET', url: '/injury/preview' });
    expect(saved.json().excluded).toEqual([{ id: pressId, name: 'Barbell Overhead Press', reasons: ['Avoided exercise'] }]);

    const viaDraft = await app.inject({
      method: 'POST', url: '/injury/preview',
      payload: draft({ avoidExerciseIds: [pressId], allowExerciseIds: [pressId] }),
    });
    expect(viaDraft.json().excluded).toEqual([{ id: pressId, name: 'Barbell Overhead Press', reasons: ['Avoided exercise'] }]);
  });

  it('avoidExerciseIds removes an exercise no pattern matches', async () => {
    await put(body({ avoidExerciseIds: [pullUpId] }));
    const res = await app.inject({ method: 'GET', url: '/injury/preview' });
    expect(excludedNames(res)).toEqual(['Barbell Overhead Press', 'Pull Up']);
  });

  it('avoidMuscles removes matching exercises with a muscle reason', async () => {
    await put(body({ avoidPatterns: [], avoidMuscles: ['chest'] }));
    const res = await app.inject({ method: 'GET', url: '/injury/preview' });
    const bench = res.json().excluded.find((e: { id: number }) => e.id === benchId);
    expect(bench?.reasons).toEqual(['Avoided muscle: chest']);
    expect(excludedNames(res)).not.toContain('Pull Up');
  });
});
