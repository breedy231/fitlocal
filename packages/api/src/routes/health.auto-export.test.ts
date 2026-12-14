// POST /health/auto-export takes Health Auto Export's REST API JSON (v2) as-is.
// Schema comes from migrate.ts on a temp DB. Values are made up.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import { parseAutoExport } from '../lib/health-auto-export.js';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-auto-export-${randomUUID()}.db`);
const ORIGINAL_TZ = process.env.TZ;
let app: FastifyInstance;

beforeAll(async () => {
  process.env.TZ = 'UTC';
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  await import('../db.js');
  const { healthRoutes } = await import('./health.js');
  app = Fastify();
  await app.register(healthRoutes);
  await app.ready();
});

afterEach(() => vi.useRealTimers());

afterAll(async () => {
  await app?.close();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

const steps = (...points: Array<[string, number]>) => ({
  name: 'step_count',
  units: 'count',
  data: points.map(([date, qty]) => ({ date, qty, source: 'iPhone|Apple Watch' })),
});

async function row(date: string) {
  const res = await app.inject({ method: 'GET', url: '/health-snapshots' });
  return (res.json() as Array<Record<string, unknown>>).find(r => r.date === date);
}

describe('parseAutoExport', () => {
  it('sums readings per phone-local day and reports what it ignored', () => {
    const parsed = parseAutoExport({
      data: {
        metrics: [
          steps(['2026-12-07 00:00:00 -0600', 100], ['2026-12-07 13:00:00 -0600', 50], ['2026-12-08 00:00:00 -0600', 7]),
          { name: 'heart_rate', units: 'count/min', data: [{ date: '2026-12-08 00:00:00 -0600', Avg: 60 }] },
          { name: 'step_count', units: 'km', data: [{ date: '2026-12-08 00:00:00 -0600', qty: 3 }] },
        ],
        workouts: [{}],
        symptoms: [],
      },
    });
    expect(Object.fromEntries(parsed.days)).toEqual({ '2026-12-07': { steps: 150 }, '2026-12-08': { steps: 7 } });
    expect(parsed.ignoredMetrics).toEqual(['heart_rate']);
    expect(parsed.ignoredDataTypes).toEqual(['workouts']);
    expect(parsed.skippedReadings).toBe(1);
  });

  it('drops readings with a bad date or qty', () => {
    const parsed = parseAutoExport({
      data: { metrics: [{ name: 'step_count', units: 'count', data: [
        { date: '2026-02-31 00:00:00 -0600', qty: 1 },
        { date: 'yesterday', qty: 1 },
        { date: '2026-12-08 00:00:00 -0600', qty: '12' },
        { date: '2026-12-08 00:00:00 -0600', qty: -5 },
      ] }] },
    });
    expect(parsed.days.size).toBe(0);
    expect(parsed.skippedReadings).toBe(4);
  });
});

describe('POST /health/auto-export', () => {
  // 10:30 pm CST on Dec 8 = 04:30 UTC on Dec 9
  const evening = new Date('2026-12-09T04:30:00Z');

  it('writes yesterday final and today so far, then replaces on re-send', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T20:00:00Z')); // 2 pm CST Dec 7: partial day
    await app.inject({ method: 'POST', url: '/health/sync', payload: { steps: 3000, sleepHours: 7 } });

    vi.setSystemTime(evening);
    const res = await app.inject({
      method: 'POST', url: '/health/auto-export',
      headers: { 'automation-name': 'FitLocal steps' },
      payload: { data: { metrics: [steps(['2026-12-07 00:00:00 -0600', 9100.6], ['2026-12-08 00:00:00 -0600', 6400])] } },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.automation).toBe('FitLocal steps');
    expect(body.applied).toEqual([
      { date: '2026-12-07', action: 'updated', steps: 9101 },
      { date: '2026-12-08', action: 'inserted', steps: 6400 },
    ]);
    expect(await row('2026-12-07')).toMatchObject({ steps: 9101, sleepHours: 7 });

    // Next run: today's count grew; it replaces, never adds.
    await app.inject({
      method: 'POST', url: '/health/auto-export',
      payload: { data: { metrics: [steps(['2026-12-08 00:00:00 -0600', 8000])] } },
    });
    expect(await row('2026-12-08')).toMatchObject({ steps: 8000 });
  });

  it('skips days after today (Central) and zero counts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(evening);
    const res = await app.inject({
      method: 'POST', url: '/health/auto-export',
      payload: { data: { metrics: [steps(['2026-12-09 00:00:00 -0600', 50], ['2026-12-01 00:00:00 -0600', 0])] } },
    });
    expect(res.json()).toMatchObject({ applied: [], skippedFutureDays: ['2026-12-09'] });
    expect(await row('2026-12-01')).toBeUndefined();
  });

  it('rejects a body without data, accepts an empty export', async () => {
    const bad = await app.inject({ method: 'POST', url: '/health/auto-export', payload: { steps: 5 } });
    expect(bad.statusCode).toBe(400);
    const empty = await app.inject({ method: 'POST', url: '/health/auto-export', payload: { data: {} } });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().applied).toEqual([]);
  });

  it('part-day readings only raise a stored day; a daily total can lower it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(evening);
    await app.inject({
      method: 'POST', url: '/health-snapshots',
      payload: { date: '2026-12-05', steps: 8000, bodyWeightKg: 90, calories: 2000, proteinG: 150 },
    });
    const post = (...points: Array<[string, number]>) => app.inject({
      method: 'POST', url: '/health/auto-export', payload: { data: { metrics: [steps(...points)] } },
    });

    await post(['2026-12-05 13:00:00 -0600', 400]);
    expect(await row('2026-12-05')).toMatchObject({ steps: 8000 });

    await post(['2026-12-05 09:00:00 -0600', 5000], ['2026-12-05 13:00:00 -0600', 4000]);
    expect(await row('2026-12-05')).toMatchObject({ steps: 9000 });

    await post(['2026-12-05 00:00:00 -0600', 8500]);
    expect(await row('2026-12-05')).toMatchObject({ steps: 8500, bodyWeightKg: 90, calories: 2000, proteinG: 150 });
  });

  it('counts a repeated timestamp once, ignores sub-1 and absurd totals, survives odd metric names', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(evening);
    const res = await app.inject({
      method: 'POST', url: '/health/auto-export',
      payload: { data: { metrics: [
        steps(['2026-12-04 00:00:00 -0600', 6400], ['2026-12-04 00:00:00 -0600', 6400]),
        steps(['2026-12-03 00:00:00 -0600', 0.3], ['2026-12-02 00:00:00 -0600', 1e300], ['2026-12-06T03:00:00Z', 50]),
        { name: 'constructor', units: 'count', data: [] },
      ] } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      applied: [{ date: '2026-12-04', action: 'inserted', steps: 6400 }],
      ignoredMetrics: ['constructor'],
      skippedReadings: 2,
    });
    expect(await row('2026-12-03')).toBeUndefined();
    expect(await row('2026-12-02')).toBeUndefined();
  });
});
