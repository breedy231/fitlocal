// Health ingest paths that had no test: the batch sync and raw-sample import the
// iOS Shortcut uses for back-fills, the manual snapshot insert, and the parts of
// POST /health/sync that the daily nutrition feed (calories + protein for
// yesterday) relies on. health.sync.test.ts covers which day a sync lands on.
//
// Schema comes from migrate.ts on a temp DB. Every number is made up, and
// deliberately implausible (100 kg, 3000 kcal), on dates in 2099.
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
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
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
  const morning = '2099-12-09T15:05:00Z';

  it('adds calories and protein to a day that already has weight and steps, without touching them', async () => {
    freeze('2099-12-08T13:00:00Z'); // 7 am CST on Dec 8: the morning weigh-in sync
    await post('/health/sync', { bodyWeightLbs: 100, steps: 1000, sleepHours: 10 });
    freeze(morning);
    const res = await post('/health/sync', { dayOffset: -1, calories: 3000, proteinG: 300 });
    expect(res.statusCode).toBe(200);
    const [row, ...extra] = rowFor('2099-12-08');
    expect(extra).toEqual([]);
    expect(row).toMatchObject({ calories: 3000, protein_g: 300, steps: 1000, sleep_hours: 10 });
    expect(row.body_weight_kg).toBeCloseTo(45.36, 2);
    // Nothing was written to today's row.
    expect(rowFor('2099-12-09')).toEqual([]);
  });

  it('creates the day when no other sync has run for it', async () => {
    freeze(morning);
    const res = await post('/health/sync', { dayOffset: -1, calories: 4000, proteinG: 400 });
    expect(res.statusCode).toBe(201);
    expect(rows().map(r => [r.date, r.calories, r.protein_g, r.steps])).toEqual([['2099-12-08', 4000, 400, null]]);
  });

  it('re-sending the same day replaces the totals and never adds a second row', async () => {
    freeze(morning);
    await post('/health/sync', { dayOffset: -1, calories: 1000, proteinG: 100 });
    await post('/health/sync', { dayOffset: -1, calories: 3000, proteinG: 300 });
    await post('/health/sync', { date: '2099-12-08', calories: 5000, proteinG: 500 });
    expect(rows().map(r => [r.date, r.calories, r.protein_g])).toEqual([['2099-12-08', 5000, 500]]);
  });

  it('a zero or missing total does not erase what is already stored', async () => {
    freeze(morning);
    await post('/health/sync', { dayOffset: -1, calories: 3000, proteinG: 300, steps: 100000 });
    const res = await post('/health/sync', { dayOffset: -1, calories: 0, proteinG: 0, steps: null });
    expect(res.statusCode).toBe(200);
    expect(rowFor('2099-12-08')[0]).toMatchObject({ calories: 3000, protein_g: 300, steps: 100000 });
  });

  it('weight in pounds is stored as kg, and wins over a kg value in the same request', async () => {
    freeze(morning);
    await post('/health/sync', { bodyWeightLbs: 1000, bodyWeightKg: 50, leanMassLbs: 500 });
    const row = rowFor('2099-12-09')[0];
    expect(row.body_weight_kg).toBe(453.59);
    expect(row.lean_mass_kg).toBe(226.8);
  });

  it('a wrong-typed value is a 400 and writes nothing', async () => {
    freeze(morning);
    const res = await post('/health/sync', { calories: 'lots' });
    expect(res.statusCode).toBe(400);
    expect(rows()).toEqual([]);
  });

  it('the oldest day the feed may write is 14 days back, counted from the Central date', async () => {
    freeze('2099-12-10T03:00:00Z'); // 9 pm CST on Dec 9: UTC is already Dec 10
    const oldest = await post('/health/sync', { dayOffset: -14, calories: 3000 });
    expect(oldest.json().date).toBe('2099-11-25');
    expect((await post('/health/sync', { dayOffset: -15, calories: 3000 })).statusCode).toBe(400);
    expect((await post('/health/sync', { date: '2099-11-25', proteinG: 300 })).statusCode).toBe(200);
    expect((await post('/health/sync', { date: '2099-11-24', proteinG: 300 })).statusCode).toBe(400);
    expect(rows().map(r => r.date)).toEqual(['2099-11-25']);
  });
});

describe('POST /health/sync-batch', () => {
  it('inserts new days and updates existing ones in one call', async () => {
    await post('/health/sync-batch', { snapshots: [{ date: '2099-05-01', steps: 1000, bodyWeightKg: 100 }] });
    const res = await post('/health/sync-batch', {
      snapshots: [
        { date: '2099-05-01', calories: 3000 },
        { date: '2099-05-02', steps: 2000, hrv: 100, restingHr: 100, sleepHours: 10, proteinG: 300 },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().synced).toEqual([
      { date: '2099-05-01', action: 'updated' },
      { date: '2099-05-02', action: 'inserted' },
    ]);
    expect(rows().map(r => [r.date, r.steps, r.body_weight_kg, r.calories])).toEqual([
      ['2099-05-01', 1000, 100, 3000], // steps and weight kept, calories added
      ['2099-05-02', 2000, null, null],
    ]);
    expect(rowFor('2099-05-02')[0]).toMatchObject({ hrv: 100, resting_hr: 100, sleep_hours: 10, protein_g: 300 });
  });

  it('a null in the batch leaves the stored value alone', async () => {
    await post('/health/sync-batch', { snapshots: [{ date: '2099-05-03', hrv: 100, waistCm: 200 }] });
    await post('/health/sync-batch', { snapshots: [{ date: '2099-05-03', hrv: null, steps: 100 }] });
    expect(rowFor('2099-05-03')[0]).toMatchObject({ hrv: 100, waist_cm: 200, steps: 100 });
  });

  it('the same day twice in one batch ends as one row', async () => {
    await post('/health/sync-batch', {
      snapshots: [{ date: '2099-05-04', steps: 1000 }, { date: '2099-05-04', steps: 2000, calories: 3000 }],
    });
    expect(rows().map(r => [r.date, r.steps, r.calories])).toEqual([['2099-05-04', 2000, 3000]]);
  });

  it('body fat sent as a fraction is stored as a percent', async () => {
    await post('/health/sync-batch', { snapshots: [{ date: '2099-05-05', bodyFatPct: 0.5 }, { date: '2099-05-06', bodyFatPct: 50 }] });
    expect(rows().map(r => r.body_fat_pct)).toEqual([50, 50]);
  });

  it('rejects an empty batch, a snapshot without a date, or a wrong-typed value, and writes nothing', async () => {
    for (const payload of [
      {},
      { snapshots: [] },
      { snapshots: [{ steps: 5 }] },
      { snapshots: [{ date: '2099-05-07', steps: 5 }, { date: '2099-05-08', steps: 'many' }] },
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
      samples: [sample('2099-06-01', 1000), sample('2099-06-01', 2000), sample('2099-06-02', 500)],
    });
    expect(res.json()).toMatchObject({ type: 'steps', samplesReceived: 3, daysAggregated: 2, inserted: 2, updated: 0 });
    await post('/health/import-samples', { type: 'sleep', samples: [sample('2099-06-01', 10), sample('2099-06-01', 2.5)] });
    await post('/health/import-samples', { type: 'calories', samples: [sample('2099-06-01', 1000.5), sample('2099-06-01', 2000.25)] });
    expect(rowFor('2099-06-01')[0]).toMatchObject({ steps: 3000, sleep_hours: 12.5, calories: 3000.75 });
    expect(rowFor('2099-06-02')[0].steps).toBe(500);
  });

  it('HRV and resting HR are averaged per day', async () => {
    await post('/health/import-samples', { type: 'hrv', samples: [sample('2099-06-03', 100), sample('2099-06-03', 200), sample('2099-06-03', 301)] });
    await post('/health/import-samples', { type: 'restingHr', samples: [sample('2099-06-03', 100), sample('2099-06-03', 200)] });
    expect(rowFor('2099-06-03')[0]).toMatchObject({ hrv: 200, resting_hr: 150 });
  });

  it('body weight keeps the last reading of the day, not a sum or an average', async () => {
    await post('/health/import-samples', {
      type: 'bodyWeight',
      samples: [sample('2099-06-04', 300), sample('2099-06-04', 100), sample('2099-06-05', 200)],
    });
    expect(rows().map(r => [r.date, r.body_weight_kg])).toEqual([['2099-06-04', 100], ['2099-06-05', 200]]);
  });

  it('a timestamp is filed under its own calendar day (the date written in the sample)', async () => {
    await post('/health/import-samples', {
      type: 'steps',
      samples: [sample('2099-06-06T23:40:00-05:00', 500), sample('2099-06-06 08:00:00 -0500', 700), sample('2099-06-07T00:10:00-05:00', 30)],
    });
    expect(rows().map(r => [r.date, r.steps])).toEqual([['2099-06-06', 1200], ['2099-06-07', 30]]);
  });

  it('importing one metric leaves the other columns of an existing day alone, and a re-import replaces rather than doubles', async () => {
    await post('/health/sync-batch', { snapshots: [{ date: '2099-06-08', calories: 3000, bodyWeightKg: 100 }] });
    const samples = [sample('2099-06-08', 3000), sample('2099-06-08', 2000)];
    const first = await post('/health/import-samples', { type: 'steps', samples });
    expect(first.json()).toMatchObject({ inserted: 0, updated: 1 });
    await post('/health/import-samples', { type: 'steps', samples });
    expect(rows().map(r => [r.date, r.steps, r.calories, r.body_weight_kg])).toEqual([['2099-06-08', 5000, 3000, 100]]);
  });

  it('rejects an unknown metric, an empty sample list, or a non-numeric value', async () => {
    for (const payload of [
      { type: 'vo2max', samples: [sample('2099-06-09', 40)] },
      { type: 'steps', samples: [] },
      { type: 'steps', samples: [{ date: '2099-06-09', value: 'ten' }] },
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
    const created = await post('/health-snapshots', { date: '2099-07-02', bodyWeightKg: 100, bodyFatPct: 0.5 });
    expect(created.statusCode).toBe(201);
    await post('/health-snapshots', { date: '2099-07-01', bodyWeightKg: 200 });
    const list = (await app.inject({ method: 'GET', url: '/health-snapshots' })).json() as { date: string; bodyWeightKg: number; bodyFatPct: number | null }[];
    expect(list.map(r => [r.date, r.bodyWeightKg, r.bodyFatPct])).toEqual([
      ['2099-07-01', 200, null],
      ['2099-07-02', 100, 50],
    ]);
  });

  it('POST requires a date and strips keys it does not know', async () => {
    expect((await post('/health-snapshots', { bodyWeightKg: 100 })).statusCode).toBe(400);
    const res = await post('/health-snapshots', { date: '2099-07-03', id: 999_999, steps: 10 });
    expect(res.statusCode).toBe(201);
    expect(res.json().id).not.toBe(999_999);
  });

  it('a POST for a day that already has a row merges into it: no second row, nothing erased', async () => {
    await post('/health/sync-batch', { snapshots: [{ date: '2099-07-04', steps: 1000, calories: 3000 }] });
    const res = await post('/health-snapshots', { date: '2099-07-04', bodyWeightKg: 100, calories: null });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ date: '2099-07-04', steps: 1000, calories: 3000, bodyWeightKg: 100 });
    expect(rowFor('2099-07-04')).toHaveLength(1);
    expect(rowFor('2099-07-04')[0]).toMatchObject({ steps: 1000, calories: 3000, body_weight_kg: 100 });
  });

  it('posting the same day twice keeps one row with the latest values', async () => {
    const first = await post('/health-snapshots', { date: '2099-07-05', bodyWeightKg: 100, bodyFatPct: 0.5 });
    expect(first.statusCode).toBe(201);
    const second = await post('/health-snapshots', { date: '2099-07-05', bodyWeightKg: 200 });
    expect(second.statusCode).toBe(200);
    expect(second.json().id).toBe(first.json().id);
    expect(rows().map(r => [r.date, r.body_weight_kg, r.body_fat_pct])).toEqual([['2099-07-05', 200, 50]]);
  });

  it('a POST with only a date for an existing day changes nothing', async () => {
    await post('/health-snapshots', { date: '2099-07-06', steps: 1000 });
    const res = await post('/health-snapshots', { date: '2099-07-06' });
    expect(res.statusCode).toBe(200);
    expect(rows().map(r => [r.date, r.steps])).toEqual([['2099-07-06', 1000]]);
  });

  it('a zero is "not sent", as in /health/sync: it never overwrites a stored value', async () => {
    await post('/health-snapshots', { date: '2099-07-07', steps: 1000, bodyWeightKg: 100, calories: 3000, hrv: 100 });
    const res = await post('/health-snapshots', { date: '2099-07-07', steps: 0, bodyWeightKg: 0, calories: 0, hrv: 0, sleepHours: 10 });
    expect(res.statusCode).toBe(200);
    expect(rowFor('2099-07-07')[0]).toMatchObject({ steps: 1000, body_weight_kg: 100, calories: 3000, hrv: 100, sleep_hours: 10 });
  });

  it('a zero on a new day is stored as empty, not as a measurement of 0', async () => {
    const res = await post('/health-snapshots', { date: '2099-07-08', steps: 0, bodyWeightKg: 0, proteinG: 300 });
    expect(res.statusCode).toBe(201);
    expect(rowFor('2099-07-08')[0]).toMatchObject({ steps: null, body_weight_kg: null, protein_g: 300 });
  });
});

describe('dates on health writes must be real YYYY-MM-DD days', () => {
  const BAD = ['2099-02-31', '2099-13-01', '0000-00-00', 'tomorrow', '7/4/2099', '2099-07-04T12:00:00Z', '', null];

  it('POST /health-snapshots refuses them and writes nothing', async () => {
    for (const date of BAD) {
      const res = await post('/health-snapshots', { date, steps: 1000 });
      expect(res.statusCode, JSON.stringify(date)).toBe(400);
    }
    expect(rows()).toEqual([]);
  });

  it('POST /health/sync-batch refuses the whole batch when one date is bad', async () => {
    for (const date of BAD) {
      const res = await post('/health/sync-batch', { snapshots: [{ date: '2099-07-09', steps: 1000 }, { date, steps: 2000 }] });
      expect(res.statusCode, JSON.stringify(date)).toBe(400);
    }
    expect(rows()).toEqual([]);
  });

  it('POST /health/import-samples skips samples whose day is not real, files the rest, and says how many it skipped', async () => {
    const res = await post('/health/import-samples', {
      type: 'steps',
      samples: [
        { date: '2099-07-10', value: 1000 },
        { date: '2099-07-10T23:00:00-05:00', value: 2000 }, // a timestamp is fine: filed under the day written in it
        { date: '2099-02-31', value: 500 },
        { date: '2099-13-01T08:00:00Z', value: 500 },
        { date: 'yesterday', value: 500 },
        { date: '', value: 500 },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ samplesReceived: 6, samplesSkipped: 4, daysAggregated: 1, inserted: 1 });
    expect(rows().map(r => [r.date, r.steps])).toEqual([['2099-07-10', 3000]]);
  });

  it('POST /health/sync still refuses an explicit date that is not a real day', async () => {
    freeze('2099-12-09T15:05:00Z');
    for (const date of ['2099-12-32', '2099-02-31', '2099-13-01']) {
      const res = await post('/health/sync', { date, steps: 1000 });
      expect(res.statusCode, date).toBe(400);
    }
    expect(rows()).toEqual([]);
  });
});

describe('health writes refuse negative numbers', () => {
  const FIELDS = ['restingHr', 'hrv', 'steps', 'calories', 'proteinG', 'bodyWeightKg', 'leanMassKg', 'waistCm', 'sleepHours'];
  const SYNC_ONLY = ['bodyWeightLbs', 'leanMassLbs', 'waistIn'];

  it('POST /health/sync refuses each negative number and writes nothing', async () => {
    for (const field of [...FIELDS, ...SYNC_ONLY]) {
      const res = await post('/health/sync', { steps: 1000, [field]: -1 });
      expect(res.statusCode, field).toBe(400);
    }
    expect((await post('/health/sync', { bodyWeightLbs: -5 })).statusCode).toBe(400);
    expect((await post('/health/sync', { steps: '-10' })).statusCode).toBe(400); // a string is coerced, then bounded
    expect(rows()).toEqual([]);
  });

  it('POST /health/sync still takes 0, null, a long sleep total and a normal body', async () => {
    freeze('2099-08-01T18:00:00Z');
    expect((await post('/health/sync', { hrv: 0, steps: 0, sleepHours: 0 })).statusCode).toBeLessThan(300);
    expect((await post('/health/sync', { hrv: null, sleepHours: null, bodyWeightLbs: null })).statusCode).toBeLessThan(300);
    // Overlapping sleep sources can add up past 24 h; that must not refuse the day's other numbers.
    const long = await post('/health/sync', { sleepHours: 24.5, steps: 4000, hrv: 60 });
    expect(long.statusCode).toBeLessThan(300);
    expect(rowFor('2099-08-01')[0]).toMatchObject({ sleep_hours: 24.5, steps: 4000, hrv: 60 });
  });

  it('POST /health-snapshots refuses each negative number and writes nothing', async () => {
    for (const field of FIELDS) {
      const res = await post('/health-snapshots', { date: '2099-08-02', [field]: -1 });
      expect(res.statusCode, field).toBe(400);
    }
    expect(rows()).toEqual([]);
  });

  it('POST /health-snapshots still takes 0 and null', async () => {
    const res = await post('/health-snapshots', { date: '2099-08-03', restingHr: 0, hrv: null, steps: 1000 });
    expect(res.statusCode).toBeLessThan(300);
    expect(rowFor('2099-08-03')).toHaveLength(1);
  });

  it('POST /health/sync-batch refuses the whole batch when one value is negative', async () => {
    for (const field of FIELDS) {
      const res = await post('/health/sync-batch', {
        snapshots: [
          { date: '2099-08-04', steps: 1000 },
          { date: '2099-08-05', steps: 2000 },
          { date: '2099-08-06', steps: 3000 },
          { date: '2099-08-07', [field]: -1 },
        ],
      });
      expect(res.statusCode, field).toBe(400);
    }
    expect(rows()).toEqual([]);
  });

  it('POST /health/sync-batch still takes 0, null and sleep over 24 h', async () => {
    const res = await post('/health/sync-batch', {
      snapshots: [{ date: '2099-08-08', steps: 0, hrv: null }, { date: '2099-08-09', sleepHours: 25, steps: 500 }],
    });
    expect(res.statusCode).toBe(200);
    expect(rowFor('2099-08-09')[0]).toMatchObject({ sleep_hours: 25, steps: 500 });
  });
});
