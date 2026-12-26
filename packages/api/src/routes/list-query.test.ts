// Query-string handling on GET /workouts (limit / offset validation) and the
// LIKE-escaping on GET /workouts?exerciseName= and GET /exercises/search?q=.
// Schema comes from migrate.ts on a throwaway DATABASE_PATH. All data is made up.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-list-query-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
const workoutIds: number[] = []; // oldest first

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  sqlite.prepare('DELETE FROM workouts').run();
  sqlite.prepare('DELETE FROM exercises').run();

  const exId = (name: string) => Number(sqlite.prepare('INSERT INTO exercises (name) VALUES (?)').run(name).lastInsertRowid);
  const pct = exId('Smith 50%_Press');
  const plain = exId('LQ Axb Curl');
  const dates = ['2031-02-01', '2031-02-02', '2031-02-03', '2031-02-04'];
  dates.forEach((date, i) => {
    const wid = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run(date).lastInsertRowid);
    workoutIds.push(wid);
    // The first (oldest) workout holds the literal-% exercise; the rest hold the plain one.
    sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)')
      .run(wid, i === 0 ? pct : plain);
  });

  const { applyErrorHandler } = await import('../lib/http.js');
  const { workoutRoutes } = await import('./workouts.js');
  const { exerciseRoutes } = await import('./exercises.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(workoutRoutes);
  await app.register(exerciseRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

const get = (url: string) => app.inject({ method: 'GET', url });

describe('GET /workouts limit / offset validation', () => {
  it.each(['limit=abc', 'limit=0', 'limit=-1', 'limit=201', 'limit=1.5', 'limit=', 'offset=-1', 'offset=x', 'offset=1.5'])(
    '%s is a 400 with the standard shape and no rows',
    async (qs) => {
      const res = await get(`/workouts?${qs}`);
      expect(res.statusCode).toBe(400);
      const body = res.json();
      expect(body.error).toBe('Validation failed');
      expect(Array.isArray(body.details)).toBe(true);
    },
  );

  it('pages newest first with limit and offset', async () => {
    const res = await get('/workouts?limit=2&offset=1');
    expect(res.statusCode).toBe(200);
    expect(res.json().map((w: { id: number }) => w.id)).toEqual([workoutIds[2], workoutIds[1]]);
  });

  it('accepts the boundaries limit=1 and limit=200', async () => {
    expect((await get('/workouts?limit=1')).json()).toHaveLength(1);
    const res = await get('/workouts?limit=200');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveLength(4);
  });

  it('no params returns everything up to the default of 50, newest first', async () => {
    const res = await get('/workouts');
    expect(res.statusCode).toBe(200);
    expect(res.json().map((w: { id: number }) => w.id)).toEqual([...workoutIds].reverse());
  });

  it('defaults to 50 rows when more exist', async () => {
    const insert = sqlite.prepare('INSERT INTO workouts (date) VALUES (?)');
    const added: number[] = [];
    for (let i = 0; i < 52; i++) added.push(Number(insert.run('2030-01-01').lastInsertRowid));
    try {
      expect((await get('/workouts')).json()).toHaveLength(50);
    } finally {
      sqlite.prepare(`DELETE FROM workouts WHERE id IN (${added.join(',')})`).run();
    }
  });

  it('ignores unknown params such as a cache-buster', async () => {
    const res = await get('/workouts?_=123&limit=2');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveLength(2);
  });

  it('still honours detail=true', async () => {
    const res = await get('/workouts?limit=1&detail=true');
    expect(res.json()[0].exerciseNames).toEqual(['LQ Axb Curl']);
  });
});

describe('GET /workouts has one fixed order: date, then id, both newest first', () => {
  // Five workouts on one date, inserted out of id order, with a newer date on top.
  const SAME_DATE_IDS = [9005, 9001, 9004, 9002, 9003]; // insertion order
  const NEWER_DATE = '2031-03-02';
  const SAME_DATE = '2031-03-01';
  let newerId: number;

  const pageIds = async (qs: string) =>
    (await get(`/workouts?${qs}`)).json().map((w: { id: number }) => w.id) as number[];

  beforeAll(() => {
    const curl = (sqlite.prepare('SELECT id FROM exercises WHERE name = ?').get('LQ Axb Curl') as { id: number }).id;
    const insert = sqlite.prepare('INSERT INTO workouts (id, date) VALUES (?, ?)');
    const addEx = sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)');
    for (const id of SAME_DATE_IDS) {
      insert.run(id, SAME_DATE);
      addEx.run(id, curl);
    }
    newerId = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run(NEWER_DATE).lastInsertRowid);
  });

  afterAll(() => {
    sqlite.prepare(`DELETE FROM workouts WHERE id IN (${[...SAME_DATE_IDS, newerId].join(',')})`).run();
  });

  it('pages of 2 at offsets 0, 2, 4 give each id once, same-date ids descending', async () => {
    const all = [
      ...(await pageIds('limit=2&offset=0')),
      ...(await pageIds('limit=2&offset=2')),
      ...(await pageIds('limit=2&offset=4')),
    ];
    expect(all).toEqual([newerId, 9005, 9004, 9003, 9002, 9001]);
  });

  it('the exerciseName query has the same order', async () => {
    const all = [
      ...(await pageIds('limit=2&offset=0&exerciseName=axb')),
      ...(await pageIds('limit=2&offset=2&exerciseName=axb')),
      ...(await pageIds('limit=2&offset=4&exerciseName=axb')),
    ];
    // The older fixture workouts also match 'axb'; they come after the five new ones.
    expect(all.slice(0, 5)).toEqual([9005, 9004, 9003, 9002, 9001]);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('GET /workouts?exerciseName= treats % and _ literally', () => {
  it('matches a plain case-insensitive substring', async () => {
    const res = await get('/workouts?exerciseName=axb');
    expect(res.json()).toHaveLength(3);
  });
  it('% matches only a name containing a literal %', async () => {
    const res = await get(`/workouts?exerciseName=${encodeURIComponent('%')}`);
    expect(res.json().map((w: { id: number }) => w.id)).toEqual([workoutIds[0]]);
  });
  it('_ matches only a name containing a literal _', async () => {
    const res = await get(`/workouts?exerciseName=${encodeURIComponent('_')}`);
    expect(res.json().map((w: { id: number }) => w.id)).toEqual([workoutIds[0]]);
  });
  it('a_b does not match "Axb"', async () => {
    expect((await get('/workouts?exerciseName=a_b')).json()).toEqual([]);
  });
});

describe('GET /exercises/search', () => {
  const names = async (q: string) =>
    ((await get(`/exercises/search?q=${encodeURIComponent(q)}`)).json() as { name: string }[]).map(e => e.name);

  it('is still a case-insensitive substring search', async () => {
    expect(await names('axb')).toEqual(['LQ Axb Curl']);
  });
  it('empty q returns []', async () => {
    expect(await names('')).toEqual([]);
    expect(await names('   ')).toEqual([]);
  });
  it('finds a literal 50% in "Smith 50%_Press"', async () => {
    expect(await names('50%')).toEqual(['Smith 50%_Press']);
  });
  it('% and _ only match names containing them literally', async () => {
    expect(await names('%')).toEqual(['Smith 50%_Press']);
    expect(await names('_')).toEqual(['Smith 50%_Press']);
    expect(await names('a_b')).toEqual([]);
    expect(await names('a%b')).toEqual([]);
  });
  it('% and _ return [] when no name contains them', async () => {
    sqlite.prepare("UPDATE exercises SET name = 'Smith Press' WHERE name = 'Smith 50%_Press'").run();
    try {
      expect(await names('%')).toEqual([]);
      expect(await names('_')).toEqual([]);
    } finally {
      sqlite.prepare("UPDATE exercises SET name = 'Smith 50%_Press' WHERE name = 'Smith Press'").run();
    }
  });
  it('keeps the 20-row cap', async () => {
    const ins = sqlite.prepare('INSERT INTO exercises (name) VALUES (?)');
    for (let i = 0; i < 25; i++) ins.run(`Cap Test ${String(i).padStart(2, '0')}`);
    try {
      expect(await names('cap test')).toHaveLength(20);
    } finally {
      sqlite.prepare("DELETE FROM exercises WHERE name LIKE 'Cap Test %'").run();
    }
  });
});

// Spec 85: ?mobility=exclude drops stretch / foam-roll rows BEFORE the 20-row cap.
describe('GET /exercises/search?mobility=exclude', () => {
  const search = async (qs: string) => {
    const res = await get(`/exercises/search?${qs}`);
    return { status: res.statusCode, rows: res.json() as { name: string }[] };
  };

  beforeAll(() => {
    const ins = sqlite.prepare('INSERT INTO exercises (name) VALUES (?)');
    for (let i = 1; i <= 25; i++) ins.run(`Test Hip Stretch ${String(i).padStart(2, '0')}`);
    for (const l of ['A', 'B', 'C']) ins.run(`Test Hip Thrust ${l}`);
  });
  afterAll(() => {
    sqlite.prepare("DELETE FROM exercises WHERE name LIKE 'Test Hip %'").run();
  });

  it('returns the 3 real exercises, not 20 stretches', async () => {
    const { status, rows } = await search('q=Test%20Hip&mobility=exclude');
    expect(status).toBe(200);
    expect(rows.map(r => r.name)).toEqual(['Test Hip Thrust A', 'Test Hip Thrust B', 'Test Hip Thrust C']);
  });
  it('without the param still returns the first 20 rows (unchanged)', async () => {
    const { rows } = await search('q=Test%20Hip');
    expect(rows).toHaveLength(20);
    expect(rows.every(r => r.name.includes('Stretch'))).toBe(true);
  });
  it('a mobility query itself is not filtered', async () => {
    const { rows } = await search('q=stretch&mobility=exclude');
    expect(rows).toHaveLength(20);
    expect(rows.every(r => /stretch/i.test(r.name))).toBe(true);
  });
  it('caps the filtered result at 20', async () => {
    const ins = sqlite.prepare('INSERT INTO exercises (name) VALUES (?)');
    for (let i = 1; i <= 22; i++) ins.run(`Test Hip Row ${String(i).padStart(2, '0')}`);
    try {
      const { rows } = await search('q=Test%20Hip&mobility=exclude');
      expect(rows).toHaveLength(20);
      expect(rows.some(r => /stretch/i.test(r.name))).toBe(false);
    } finally {
      sqlite.prepare("DELETE FROM exercises WHERE name LIKE 'Test Hip Row %'").run();
    }
  });
  it('an empty q is still []', async () => {
    expect((await search('q=&mobility=exclude')).rows).toEqual([]);
  });
  it('a bad mobility value is a 400', async () => {
    expect((await search('q=hip&mobility=include')).status).toBe(400);
  });
});
