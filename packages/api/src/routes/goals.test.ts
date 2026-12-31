// PUT /goals must distinguish "key omitted" (leave column alone) from an
// explicit null (clear the column). Schema comes from migrate.ts on a temp DB.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-goals-${randomUUID()}.db`);
let app: FastifyInstance;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  await import('../db.js');
  const { goalRoutes } = await import('./goals.js');
  app = Fastify();
  await app.register(goalRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

async function put(payload: Record<string, unknown>) {
  const res = await app.inject({ method: 'PUT', url: '/goals', payload });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe('PUT /goals', () => {
  it('stores values on first save', async () => {
    const g = await put({
      targetCalories: 2000,
      cutStartDate: '2026-09-01',
      cutEndDate: '2026-11-24',
    });
    expect(g.targetCalories).toBe(2000);
    expect(g.cutEndDate).toBe('2026-11-24');
  });

  it('leaves a column unchanged when its key is omitted', async () => {
    const g = await put({ targetProteinG: 180 });
    expect(g.targetProteinG).toBe(180);
    expect(g.targetCalories).toBe(2000);
    expect(g.cutEndDate).toBe('2026-11-24');
  });

  it('clears a column when it is explicitly null', async () => {
    const g = await put({ cutStartDate: null, cutEndDate: null });
    expect(g.cutStartDate).toBeNull();
    expect(g.cutEndDate).toBeNull();
    expect(g.targetCalories).toBe(2000);
    const fresh = (await app.inject({ method: 'GET', url: '/goals' })).json();
    expect(fresh.cutEndDate).toBeNull();
  });
});

describe('PUT /goals validation', () => {
  const getGoals = async () => (await app.inject({ method: 'GET', url: '/goals' })).json();
  const rawPut = (payload: Record<string, unknown>) =>
    app.inject({ method: 'PUT', url: '/goals', payload });

  it('refuses malformed or impossible dates and leaves stored goals unchanged', async () => {
    await put({ targetCalories: 2100, cutStartDate: '2026-01-05', cutEndDate: '2026-03-01' });
    const before = await getGoals();
    for (const field of ['cutStartDate', 'cutEndDate', 'goalModeStartDate']) {
      for (const bad of ['soon', '2026-13-01', '2026-02-31', '']) {
        const res = await rawPut({ [field]: bad });
        expect(res.statusCode, `${field}=${JSON.stringify(bad)}`).toBe(400);
      }
    }
    expect(await getGoals()).toEqual(before);
  });

  it('answers a pattern-valid but unreal day with the details message', async () => {
    const res = await rawPut({ cutStartDate: '2026-02-31' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'Validation failed',
      details: ['cutStartDate must be a real calendar date (YYYY-MM-DD)'],
    });
  });

  it('accepts a real date and null still clears it', async () => {
    expect((await put({ cutStartDate: '2026-03-01' })).cutStartDate).toBe('2026-03-01');
    expect((await put({ cutStartDate: null })).cutStartDate).toBeNull();
    expect((await put({ goalModeStartDate: null })).goalModeStartDate).toBeNull();
  });

  it('refuses negative numbers, and 0 for target calories and goal weight', async () => {
    await put({ targetCalories: 2000, targetWeightKg: 80 });
    const before = await getGoals();
    for (const body of [{ targetCalories: -1 }, { maxHr: -5 }, { targetWeightKg: -0.5 },
      { maintenanceCalories: -1 }, { targetProteinG: -1 },
      { targetCalories: 0 }, { targetWeightKg: 0 }, { targetCalories: 0.5 }]) {
      expect((await rawPut(body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(await getGoals()).toEqual(before);
  });

  it('still accepts 0 for maintenance, protein and max heart rate, and null clears', async () => {
    const g = await put({ maintenanceCalories: 0, targetProteinG: 0, maxHr: 0 });
    expect(g.maintenanceCalories).toBe(0);
    expect(g.targetProteinG).toBe(0);
    expect(g.maxHr).toBe(0);
    const cleared = await put({ targetCalories: null, targetWeightKg: null });
    expect(cleared.targetCalories).toBeNull();
    expect(cleared.targetWeightKg).toBeNull();
  });

  it('a valid field plus a 0 target writes neither', async () => {
    await put({ targetCalories: 1900, targetWeightKg: 75, targetProteinG: 150 });
    const before = await getGoals();
    for (const bad of [{ targetCalories: 0 }, { targetWeightKg: 0 }]) {
      const res = await rawPut({ targetProteinG: 200, ...bad });
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(await getGoals()).toEqual(before);
  });

  it('a 400 writes nothing even when other fields are valid', async () => {
    await put({ targetProteinG: 150, cutStartDate: '2026-01-05' });
    const before = await getGoals();
    const res = await rawPut({ targetProteinG: 200, cutStartDate: 'soon' });
    expect(res.statusCode).toBe(400);
    const res2 = await rawPut({ targetProteinG: 200, cutEndDate: '2026-02-31' });
    expect(res2.statusCode).toBe(400);
    const res3 = await rawPut({ targetProteinG: 200, maxHr: -5 });
    expect(res3.statusCode).toBe(400);
    expect(await getGoals()).toEqual(before);
  });
});

describe('GET /goals/weight-trend weekly rate', () => {
  it('uses the point nearest 7 days back (Chicago date), not the first in range', async () => {
    const { sqlite } = await import('../db.js');
    sqlite.exec('DELETE FROM health_snapshots');
    const ins = sqlite.prepare('INSERT INTO health_snapshots (date, body_weight_kg) VALUES (?, ?)');
    ins.run('2026-09-01', 90);
    ins.run('2026-11-01', 86);
    ins.run('2026-11-09', 85);

    // 22:00 Chicago on 2026-11-09 is already 2026-11-10 in UTC.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-10T04:00:00Z'));
    try {
      const body = (await app.inject({ method: 'GET', url: '/goals/weight-trend?since=2026-08-01' })).json();
      // prior = 11-01 (8 days before latest): (85-86)/8 kg/day * 7 * 2.2046 = -1.9 lbs/wk
      expect(body.weeklyRateLbs).toBe(-1.9);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('goal mode (#132)', () => {
  it('saves lean-out with a start date and reports it as pending before then', async () => {
    const g = await put({ goalMode: 'leanout', goalModeStartDate: '2999-01-01' });
    expect(g.goalMode).toBe('leanout');
    expect(g.goalModeStartDate).toBe('2999-01-01');
    const t = (await app.inject({ method: 'GET', url: '/goals/training-mode' })).json();
    expect(t).toEqual({ mode: 'normal', goal: 'leanout', pending: { reason: 'starts_later', startDate: '2999-01-01' } });
  });

  it('is on when the start date is cleared (no workouts, so no re-entry)', async () => {
    await put({ goalModeStartDate: null });
    const t = (await app.inject({ method: 'GET', url: '/goals/training-mode' })).json();
    expect(t).toEqual({ mode: 'leanout', goal: 'leanout', pending: null });
  });

  it('saves goal cut, round-trips it, and trains like lean-out', async () => {
    const g = await put({ goalMode: 'cut', goalModeStartDate: null });
    expect(g.goalMode).toBe('cut');
    const read = (await app.inject({ method: 'GET', url: '/goals' })).json();
    expect(read.goalMode).toBe('cut');
    const t = (await app.inject({ method: 'GET', url: '/goals/training-mode' })).json();
    expect(t).toEqual({ mode: 'leanout', goal: 'cut', pending: null });
    await put({ goalMode: null });
  });

  it('goal cut with a future start date is pending', async () => {
    await put({ goalMode: 'cut', goalModeStartDate: '2999-01-01' });
    const t = (await app.inject({ method: 'GET', url: '/goals/training-mode' })).json();
    expect(t).toEqual({ mode: 'normal', goal: 'cut', pending: { reason: 'starts_later', startDate: '2999-01-01' } });
    await put({ goalMode: null, goalModeStartDate: null });
  });

  it('rejects an unknown mode and a malformed date', async () => {
    for (const payload of [{ goalMode: 'bulk' }, { goalModeStartDate: '12/10/2026' }]) {
      const res = await app.inject({ method: 'PUT', url: '/goals', payload });
      expect(res.statusCode).toBe(400);
    }
  });

  it('turning it off clears the mode', async () => {
    const g = await put({ goalMode: null, goalModeStartDate: null });
    expect(g.goalMode).toBeNull();
    const t = (await app.inject({ method: 'GET', url: '/goals/training-mode' })).json();
    expect(t.mode).toBe('normal');
    expect(t.goal).toBeNull();
  });
});

describe('GET /goals/daily-nutrition', () => {
  it("reports the Central day in the evening, not the server's UTC day", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T00:56:00Z')); // 6:56 pm CST on Dec 6
    try {
      await put({ targetCalories: 2100 });
      const res = await app.inject({ method: 'GET', url: '/goals/daily-nutrition' });
      expect(res.json().date).toBe('2026-12-06');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a stored 0 target reads as unset', () => {
  const get = async (url: string) => (await app.inject({ method: 'GET', url })).json();

  async function storeZeros() {
    const { sqlite } = await import('../db.js');
    await put({ maintenanceCalories: null, targetProteinG: 120 });
    sqlite.exec('UPDATE user_goals SET target_calories = 0, target_weight_kg = 0');
    return sqlite;
  }

  it('/goals, /goals/daily-nutrition and /goals/weight-trend answer null, and the row keeps 0', async () => {
    const sqlite = await storeZeros();
    sqlite.exec('DELETE FROM health_snapshots');

    const goals = await get('/goals');
    expect(goals.targetCalories).toBeNull();
    expect(goals.targetWeightKg).toBeNull();
    expect(goals.targetProteinG).toBe(120);

    expect((await get('/goals/daily-nutrition')).calories.target).toBeNull();

    // No weigh-ins: the early return.
    const empty = await get('/goals/weight-trend');
    expect(empty.targetWeightKg).toBeNull();

    // With weigh-ins: the main return.
    sqlite.prepare('INSERT INTO health_snapshots (date, body_weight_kg) VALUES (?, ?)').run('2026-12-29', 80);
    const trend = await get('/goals/weight-trend?since=2026-12-01');
    expect(trend.points.length).toBe(1);
    expect(trend.targetWeightKg).toBeNull();

    expect(sqlite.prepare('SELECT target_calories AS c, target_weight_kg AS w FROM user_goals').get())
      .toEqual({ c: 0, w: 0 });
    sqlite.exec('DELETE FROM health_snapshots');
  });

  it('a stored negative reads as unset too', async () => {
    const sqlite = await storeZeros();
    sqlite.exec('UPDATE user_goals SET target_calories = -50, target_weight_kg = -3');
    const goals = await get('/goals');
    expect(goals.targetCalories).toBeNull();
    expect(goals.targetWeightKg).toBeNull();
    expect((await get('/goals/daily-nutrition')).calories.target).toBeNull();
    expect((await get('/goals/weight-trend')).targetWeightKg).toBeNull();
  });

  it('a real stored target still reads back', async () => {
    await put({ targetCalories: 1850, targetWeightKg: 79.4 });
    expect((await get('/goals')).targetCalories).toBe(1850);
    expect((await get('/goals/daily-nutrition')).calories.target).toBe(1850);
    expect((await get('/goals/weight-trend')).targetWeightKg).toBe(79.4);
  });

  it('the assistant context does not list a 0 target calories or goal weight', async () => {
    const { assembleContext } = await import('../lib/assistant/context.js');
    await storeZeros();
    const zero = assembleContext();
    expect(zero).toContain('Nutrition targets: protein 120g');
    expect(zero).not.toMatch(/target calories|goal weight/);

    await put({ targetCalories: 1850, targetWeightKg: 79.4 });
    const real = assembleContext();
    expect(real).toContain('target calories 1850');
    expect(real).toContain('goal weight 175 lbs');
  });
});
