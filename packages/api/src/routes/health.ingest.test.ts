// Health ingest paths that had no test: the batch sync and raw-sample import the
// iOS Shortcut uses for back-fills, the manual snapshot insert, and the parts of
// POST /health/sync that the daily nutrition feed (calories + protein for
// yesterday) relies on. health.sync.test.ts covers which day a sync lands on.
//
// Schema comes from migrate.ts on a temp DB. Every number is made up.
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-health-ingest-${randomUUID()}.db`);
const ORIGINAL_TZ = process.env.TZ;
let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;

interface Row {
  date: string;
  resting_hr: number | null;
  hrv: number | null;
  sleep_hours: number | null;
  calories: number | null;
  protein_g: number | null;
  steps: number | null;
  body_weight_kg: number | null;
  body_fat_pct: number | null;
  lean_mass_kg: number | null;
  waist_cm: number | null;
}

beforeAll(async () => {
  process.env.TZ = 'UTC';
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  const { applyErrorHandler } = await import('../lib/http.js');
  const { healthRoutes } = await import('./health.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(healthRoutes);
  await app.ready();
});

beforeEach(() => {
  sqlite.prepare('DELETE FROM health_snapshots').run();
});

afterEach(() => vi.useRealTimers());

afterAll(async () => {
  await app?.close();
  process.env.TZ = ORIGINAL_TZ;
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

const rows = () => sqlite.prepare('SELECT * FROM health_snapshots ORDER BY date, id').all() as Row[];
const rowFor = (date: string) => rows().filter(r => r.date === date);
const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });

function freeze(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

describe('POST /health/sync as the daily nutrition feed', () => {
  // 9:05 am CST on Dec 9; the feed sends yesterday's final totals.
  const morning = '2026-12-09T15:05:00Z';

  it('adds calories and protein to a day that already has weight and steps, without touching them', async () => {
    freeze('2026-12-08T13:00:00Z'); // 7 am CST on Dec 8: the morning weigh-in sync
    await post('/health/sync', { bodyWeightLbs: 180, steps: 2500, sleepHours: 7.5 });
    freeze(morning);
    const res = await post('/health/sync', { dayOffset: -1, calories: 2150, proteinG: 165 });
    expect(res.statusCode).toBe(200);
    const [row, ...extra] = rowFor('2026-12-08');
    expect(extra).toEqual([]);
    expect(row).toMatchObject({ calories: 2150, protein_g: 165, steps: 2500, sleep_hours: 7.5 });
    expect(row.body_weight_kg).toBeCloseTo(81.65, 2);
    // Nothing was written to today's row.
    expect(rowFor('2026-12-09')).toEqual([]);
  });

  it('creates the day when no other sync has run for it', async () => {
    freeze(morning);
    const res = await post('/health/sync', { dayOffset: -1, calories: 1900, proteinG: 150 });
    expect(res.statusCode).toBe(201);
    expect(rows().map(r => [r.date, r.calories, r.protein_g, r.steps])).toEqual([['2026-12-08', 1900, 150, null]]);
  });

  it('re-sending the same day replaces the totals and never adds a second row', async () => {
    freeze(morning);
    await post('/health/sync', { dayOffset: -1, calories: 1200, proteinG: 80 });
    await post('/health/sync', { dayOffset: -1, calories: 2150, proteinG: 165 });
    await post('/health/sync', { date: '2026-12-08', calories: 2200, proteinG: 170 });
    expect(rows().map(r => [r.date, r.calories, r.protein_g])).toEqual([['2026-12-08', 2200, 170]]);
  });

  it('a zero or missing total does not erase what is already stored', async () => {
    freeze(morning);
    await post('/health/sync', { dayOffset: -1, calories: 2150, proteinG: 165, steps: 9000 });
    const res = await post('/health/sync', { dayOffset: -1, calories: 0, proteinG: 0, steps: null });
    expect(res.statusCode).toBe(200);
    expect(rowFor('2026-12-08')[0]).toMatchObject({ calories: 2150, protein_g: 165, steps: 9000 });
  });

  it('weight in pounds is stored as kg, and wins over a kg value in the same request', async () => {
    freeze(morning);
    await post('/health/sync', { bodyWeightLbs: 200, bodyWeightKg: 50, leanMassLbs: 150 });
    const row = rowFor('2026-12-09')[0];
    expect(row.body_weight_kg).toBe(90.72);
    expect(row.lean_mass_kg).toBe(68.04);
  });

  it('a wrong-typed value is a 400 and writes nothing', async () => {
    freeze(morning);
    const res = await post('/health/sync', { calories: 'lots' });
    expect(res.statusCode).toBe(400);
    expect(rows()).toEqual([]);
  });

  it('the oldest day the feed may write is 14 days back, counted from the Central date', async () => {
    freeze('2026-12-10T03:00:00Z'); // 9 pm CST on Dec 9: UTC is already Dec 10
    const oldest = await post('/health/sync', { dayOffset: -14, calories: 2000 });
    expect(oldest.json().date).toBe('2026-11-25');
    expect((await post('/health/sync', { dayOffset: -15, calories: 2000 })).statusCode).toBe(400);
    expect((await post('/health/sync', { date: '2026-11-25', proteinG: 140 })).statusCode).toBe(200);
    expect((await post('/health/sync', { date: '2026-11-24', proteinG: 140 })).statusCode).toBe(400);
    expect(rows().map(r => r.date)).toEqual(['2026-11-25']);
  });
});

describe('POST /health/sync-batch', () => {
  it('inserts new days and updates existing ones in one call', async () => {
    await post('/health/sync-batch', { snapshots: [{ date: '2026-05-01', steps: 4000, bodyWeightKg: 82 }] });
    const res = await post('/health/sync-batch', {
      snapshots: [
        { date: '2026-05-01', calories: 2100 },
        { date: '2026-05-02', steps: 7000, hrv: 48, restingHr: 56, sleepHours: 6.8, proteinG: 150 },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().synced).toEqual([
      { date: '2026-05-01', action: 'updated' },
      { date: '2026-05-02', action: 'inserted' },
    ]);
    expect(rows().map(r => [r.date, r.steps, r.body_weight_kg, r.calories])).toEqual([
      ['2026-05-01', 4000, 82, 2100], // steps and weight kept, calories added
      ['2026-05-02', 7000, null, null],
    ]);
    expect(rowFor('2026-05-02')[0]).toMatchObject({ hrv: 48, resting_hr: 56, sleep_hours: 6.8, protein_g: 150 });
  });

  it('a null in the batch leaves the stored value alone', async () => {
    await post('/health/sync-batch', { snapshots: [{ date: '2026-05-03', hrv: 52, waistCm: 88.5 }] });
    await post('/health/sync-batch', { snapshots: [{ date: '2026-05-03', hrv: null, steps: 100 }] });
    expect(rowFor('2026-05-03')[0]).toMatchObject({ hrv: 52, waist_cm: 88.5, steps: 100 });
  });

  it('the same day twice in one batch ends as one row', async () => {
    await post('/health/sync-batch', {
      snapshots: [{ date: '2026-05-04', steps: 1000 }, { date: '2026-05-04', steps: 6000, calories: 1800 }],
    });
    expect(rows().map(r => [r.date, r.steps, r.calories])).toEqual([['2026-05-04', 6000, 1800]]);
  });

  it('body fat sent as a fraction is stored as a percent', async () => {
    await post('/health/sync-batch', { snapshots: [{ date: '2026-05-05', bodyFatPct: 0.21 }, { date: '2026-05-06', bodyFatPct: 20.5 }] });
    expect(rows().map(r => r.body_fat_pct)).toEqual([21, 20.5]);
  });

  it('rejects an empty batch, a snapshot without a date, or a wrong-typed value, and writes nothing', async () => {
    for (const payload of [
      {},
      { snapshots: [] },
      { snapshots: [{ steps: 5 }] },
      { snapshots: [{ date: '2026-05-07', steps: 5 }, { date: '2026-05-08', steps: 'many' }] },
    ]) {
      const res = await post('/health/sync-batch', payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(rows()).toEqual([]);
  });
});

describe('POST /health/import-samples', () => {
  const sample = (date: string, value: number) => ({ date, value });

  it('steps, sleep and calories are summed per day', async () => {
    const res = await post('/health/import-samples', {
      type: 'steps',
      samples: [sample('2026-06-01', 1200), sample('2026-06-01', 3400), sample('2026-06-02', 800)],
    });
    expect(res.json()).toMatchObject({ type: 'steps', samplesReceived: 3, daysAggregated: 2, inserted: 2, updated: 0 });
    await post('/health/import-samples', { type: 'sleep', samples: [sample('2026-06-01', 6.5), sample('2026-06-01', 1.25)] });
    await post('/health/import-samples', { type: 'calories', samples: [sample('2026-06-01', 650.4), sample('2026-06-01', 900.2)] });
    expect(rowFor('2026-06-01')[0]).toMatchObject({ steps: 4600, sleep_hours: 7.75, calories: 1550.6 });
    expect(rowFor('2026-06-02')[0].steps).toBe(800);
  });

  it('HRV and resting HR are averaged per day', async () => {
    await post('/health/import-samples', { type: 'hrv', samples: [sample('2026-06-03', 40), sample('2026-06-03', 50), sample('2026-06-03', 63)] });
    await post('/health/import-samples', { type: 'restingHr', samples: [sample('2026-06-03', 54), sample('2026-06-03', 58)] });
    expect(rowFor('2026-06-03')[0]).toMatchObject({ hrv: 51, resting_hr: 56 });
  });

  it('body weight keeps the last reading of the day, not a sum or an average', async () => {
    await post('/health/import-samples', {
      type: 'bodyWeight',
      samples: [sample('2026-06-04', 82.4), sample('2026-06-04', 81.9), sample('2026-06-05', 81.7)],
    });
    expect(rows().map(r => [r.date, r.body_weight_kg])).toEqual([['2026-06-04', 81.9], ['2026-06-05', 81.7]]);
  });

  it('a timestamp is filed under its own calendar day (the date written in the sample)', async () => {
    await post('/health/import-samples', {
      type: 'steps',
      samples: [sample('2026-06-06T23:40:00-05:00', 500), sample('2026-06-06 08:00:00 -0500', 700), sample('2026-06-07T00:10:00-05:00', 30)],
    });
    expect(rows().map(r => [r.date, r.steps])).toEqual([['2026-06-06', 1200], ['2026-06-07', 30]]);
  });

  it('importing one metric leaves the other columns of an existing day alone, and a re-import replaces rather than doubles', async () => {
    await post('/health/sync-batch', { snapshots: [{ date: '2026-06-08', calories: 2000, bodyWeightKg: 80 }] });
    const samples = [sample('2026-06-08', 3000), sample('2026-06-08', 2000)];
    const first = await post('/health/import-samples', { type: 'steps', samples });
    expect(first.json()).toMatchObject({ inserted: 0, updated: 1 });
    await post('/health/import-samples', { type: 'steps', samples });
    expect(rows().map(r => [r.date, r.steps, r.calories, r.body_weight_kg])).toEqual([['2026-06-08', 5000, 2000, 80]]);
  });

  it('rejects an unknown metric, an empty sample list, or a non-numeric value', async () => {
    for (const payload of [
      { type: 'vo2max', samples: [sample('2026-06-09', 40)] },
      { type: 'steps', samples: [] },
      { type: 'steps', samples: [{ date: '2026-06-09', value: 'ten' }] },
      { type: 'steps' },
    ]) {
      const res = await post('/health/import-samples', payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(rows()).toEqual([]);
  });
});

describe('/health-snapshots', () => {
  it('POST stores a manual entry and GET lists days oldest first', async () => {
    const created = await post('/health-snapshots', { date: '2026-07-02', bodyWeightKg: 80.5, bodyFatPct: 0.2 });
    expect(created.statusCode).toBe(201);
    await post('/health-snapshots', { date: '2026-07-01', bodyWeightKg: 80.9 });
    const list = (await app.inject({ method: 'GET', url: '/health-snapshots' })).json() as { date: string; bodyWeightKg: number; bodyFatPct: number | null }[];
    expect(list.map(r => [r.date, r.bodyWeightKg, r.bodyFatPct])).toEqual([
      ['2026-07-01', 80.9, null],
      ['2026-07-02', 80.5, 20],
    ]);
  });

  it('POST requires a date and strips keys it does not know', async () => {
    expect((await post('/health-snapshots', { bodyWeightKg: 80 })).statusCode).toBe(400);
    const res = await post('/health-snapshots', { date: '2026-07-03', id: 77, steps: 10 });
    expect(res.statusCode).toBe(201);
    expect(res.json().id).not.toBe(77);
  });

  // BUG (routes/health.ts POST /health-snapshots + migrate.ts health_snapshots):
  // the table has no UNIQUE constraint on `date` and this route always INSERTs,
  // so logging a second value for a day that already has a row (say a weigh-in
  // after the morning Health sync) makes a second row for that date. Readers
  // that take "the row for a date" then see either one, and /health/sync's
  // UPDATE ... WHERE date = ? rewrites both.
  it.fails('BUG: a second POST for the same date does not create a second row for that day', async () => {
    await post('/health/sync-batch', { snapshots: [{ date: '2026-07-04', steps: 5000 }] });
    await post('/health-snapshots', { date: '2026-07-04', bodyWeightKg: 80.2 });
    expect(rowFor('2026-07-04')).toHaveLength(1);
  });
});
