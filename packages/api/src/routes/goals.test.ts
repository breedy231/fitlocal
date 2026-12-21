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

  it('refuses negative numbers but accepts 0 and null', async () => {
    const before = await getGoals();
    for (const body of [{ targetCalories: -1 }, { maxHr: -5 }, { targetWeightKg: -0.5 },
      { maintenanceCalories: -1 }, { targetProteinG: -1 }]) {
      expect((await rawPut(body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(await getGoals()).toEqual(before);
    const g = await put({ targetCalories: 0, maxHr: 0, targetWeightKg: 0 });
    expect(g.targetCalories).toBe(0);
    expect(g.maxHr).toBe(0);
    expect((await put({ targetCalories: null })).targetCalories).toBeNull();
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
