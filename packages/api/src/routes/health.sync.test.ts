// POST /health/sync must date the row by America/Chicago, not the server clock.
// Fly runs in UTC, so an evening sync used to land on tomorrow's row.
// Schema comes from migrate.ts on a temp DB. Values are made up.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-health-sync-${randomUUID()}.db`);
const ORIGINAL_TZ = process.env.TZ;
let app: FastifyInstance;

beforeAll(async () => {
  process.env.TZ = 'UTC'; // what Fly, CI and cloud containers run with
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

describe('POST /health/sync', () => {
  it('dates an evening (Central) sync as today, not tomorrow', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-12T03:30:00Z')); // 9:30 pm CST on Nov 11
    const res = await app.inject({ method: 'POST', url: '/health/sync', payload: { steps: 1234 } });
    expect(res.statusCode).toBe(201);
    expect(res.json().date).toBe('2026-11-11');
  });

  it('dates a morning sync as the same Central day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-12T14:00:00Z')); // 8 am CST on Nov 12
    const res = await app.inject({ method: 'POST', url: '/health/sync', payload: { steps: 4321 } });
    expect(res.json().date).toBe('2026-11-12');
  });
});

describe('POST /health/sync leanness fields (#132)', () => {
  it('stores waist from inches and keeps it when a later sync omits it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T15:00:00Z'));
    const first = await app.inject({ method: 'POST', url: '/health/sync', payload: { waistIn: 34, bodyFatPct: 0.19 } });
    expect([200, 201]).toContain(first.statusCode);
    const again = await app.inject({ method: 'POST', url: '/health/sync', payload: { steps: 900 } });
    const row = again.json();
    expect(row.waist_cm ?? row.waistCm).toBe(86.4);
    expect(row.body_fat_pct ?? row.bodyFatPct).toBe(19);
  });
});

describe('POST /health/sync for another day', () => {
  // 10:30 pm CST on Dec 7 = 04:30 UTC on Dec 8
  const evening = new Date('2026-12-08T04:30:00Z');

  it('dayOffset -1 writes yesterday (Central) and replaces a partial total', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T18:00:00Z')); // noon CST on Dec 6: partial day
    await app.inject({ method: 'POST', url: '/health/sync', payload: { calories: 800, proteinG: 40, bodyWeightLbs: 176 } });
    vi.setSystemTime(evening);
    const res = await app.inject({ method: 'POST', url: '/health/sync', payload: { dayOffset: -1, calories: 2050, proteinG: 170 } });
    expect(res.statusCode).toBe(200);
    const row = res.json();
    expect(row.date).toBe('2026-12-06');
    expect(row.calories).toBe(2050);
    expect(row.protein_g).toBe(170);
    expect(row.body_weight_kg).toBeCloseTo(79.83, 1); // untouched by the re-send
  });

  it('accepts an explicit date and rejects bad ones', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(evening);
    const ok = await app.inject({ method: 'POST', url: '/health/sync', payload: { date: '2026-12-05', steps: 5000 } });
    expect(ok.json().date).toBe('2026-12-05');
    for (const payload of [
      { date: '2026-12-08', steps: 1 }, // tomorrow in Central (already "today" in UTC)
      { date: '2026-11-01', steps: 1 }, // too far back
      { date: '2026-02-31', steps: 1 }, // not a real day
      { date: '12/5/2026', steps: 1 },
      { date: '2026-12-05', dayOffset: -1, steps: 1 },
      { dayOffset: 1, steps: 1 },
    ]) {
      const res = await app.inject({ method: 'POST', url: '/health/sync', payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });
});

describe('POST /health/sync unknown fields', () => {
  it('lists fields it ignored so a misnamed Shortcut key is visible', async () => {
    const res = await app.inject({ method: 'POST', url: '/health/sync', payload: { steps: 100, weight: 176, Weight_lbs: 176 } });
    expect([200, 201]).toContain(res.statusCode);
    expect(res.json().ignoredFields).toEqual(['weight', 'Weight_lbs']);
  });

  it('returns an empty list when every field is known', async () => {
    const res = await app.inject({ method: 'POST', url: '/health/sync', payload: { bodyWeightLbs: 176 } });
    expect(res.json().ignoredFields).toEqual([]);
  });
});
