// Spec 94: the multi-day health imports never store a zero or negative reading
// (zero = "not sent", below zero = broken source), import-samples keeps the
// latest body reading by timestamp, and no request body reaches the logs.
// Schema comes from migrate.ts on a temp DB. Every number is made up.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-health-zero-${randomUUID()}.db`);
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'fitlocal-hk-zero-'));
let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let logged = '';

interface Row {
  date: string;
  hrv: number | null;
  steps: number | null;
  calories: number | null;
  body_weight_kg: number | null;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  const { healthRoutes } = await import('./health.js');
  const { hrRoutes } = await import('./hr.js');
  const { workoutSessionRoutes } = await import('./workout-sessions.js');
  app = Fastify({
    logger: { level: 'trace', stream: { write: (line: string) => void (logged += line) } },
  });
  app.addContentTypeParser('application/zip', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  await app.register(healthRoutes);
  await app.register(hrRoutes);
  await app.register(workoutSessionRoutes);
  await app.ready();
});

beforeEach(() => {
  sqlite.prepare('DELETE FROM health_snapshots').run();
  logged = '';
});

afterAll(async () => {
  await app?.close();
  fs.rmSync(WORK, { recursive: true, force: true });
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

const DAY = '2026-01-06';
const row = (date = DAY) => sqlite.prepare('SELECT * FROM health_snapshots WHERE date = ?').get(date) as Row | undefined;
const seed = (r: Partial<Record<'steps' | 'hrv' | 'body_weight_kg' | 'calories', number>>) => {
  sqlite
    .prepare('INSERT INTO health_snapshots (date, steps, hrv, body_weight_kg, calories) VALUES (?, ?, ?, ?, ?)')
    .run(DAY, r.steps ?? null, r.hrv ?? null, r.body_weight_kg ?? null, r.calories ?? null);
};
const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });

function rec(type: string, unit: string, date: string, value: number) {
  const d = `${date} 12:00:00 -0600`;
  return ` <Record type="HKQuantityTypeIdentifier${type}" sourceName="Test" unit="${unit}" creationDate="${d}" startDate="${d}" endDate="${d}" value="${value}"/>`;
}
function zipOf(records: string[]): Buffer {
  const dir = path.join(WORK, randomUUID());
  fs.mkdirSync(path.join(dir, 'apple_health_export'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'apple_health_export', 'export.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_US">\n${records.join('\n')}\n</HealthData>\n`,
  );
  execSync('zip -q -r export.zip apple_health_export', { cwd: dir });
  return fs.readFileSync(path.join(dir, 'export.zip'));
}
const importApple = (records: string[]) =>
  app.inject({ method: 'POST', url: '/health/import-apple', headers: { 'content-type': 'application/zip' }, payload: zipOf(records) });

describe('sync-batch', () => {
  it('zeros do not overwrite stored weight, steps and HRV', async () => {
    seed({ body_weight_kg: 70, steps: 5000, hrv: 40 });
    const res = await post('/health/sync-batch', { snapshots: [{ date: DAY, bodyWeightKg: 0, steps: 0, hrv: 0 }] });
    expect(res.statusCode).toBe(200);
    expect(res.json().synced).toEqual([{ date: DAY, action: 'updated' }]);
    expect(row()).toMatchObject({ body_weight_kg: 70, steps: 5000, hrv: 40 });
  });

  it('a new day of all zeros and nulls still gets a row and answers inserted', async () => {
    const res = await post('/health/sync-batch', { snapshots: [{ date: DAY, steps: 0, hrv: null }] });
    expect(res.json().synced).toEqual([{ date: DAY, action: 'inserted' }]);
    expect(row()).toMatchObject({ steps: null, hrv: null });
  });
});

describe('import-samples', () => {
  it('a zero body weight does not overwrite the stored one', async () => {
    seed({ body_weight_kg: 70 });
    const res = await post('/health/import-samples', { type: 'bodyWeight', samples: [{ date: DAY, value: 0 }] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ daysAggregated: 0, inserted: 0, updated: 0, samplesSkipped: 0 });
    expect(row()!.body_weight_kg).toBe(70);
  });

  it('a negative steps sample is skipped, counted, and not stored', async () => {
    seed({ steps: 5000 });
    const res = await post('/health/import-samples', { type: 'steps', samples: [{ date: DAY, value: -50 }] });
    expect(res.json()).toMatchObject({ samplesSkipped: 1, daysAggregated: 0 });
    expect(row()!.steps).toBe(5000);
  });

  it('a zero HRV sample is left out of the average', async () => {
    const res = await post('/health/import-samples', { type: 'hrv', samples: [{ date: DAY, value: 0 }, { date: DAY, value: 40 }] });
    expect(res.json()).toMatchObject({ samplesSkipped: 0, daysAggregated: 1, inserted: 1 });
    expect(row()!.hrv).toBe(40);
  });

  it('steps -50 and 1000 on one day store 1000 and skip one sample', async () => {
    const res = await post('/health/import-samples', { type: 'steps', samples: [{ date: DAY, value: -50 }, { date: DAY, value: 1000 }] });
    expect(res.json()).toMatchObject({ samplesSkipped: 1, daysAggregated: 1 });
    expect(row()!.steps).toBe(1000);
  });

  it('a bad day does not lose the good days in the same request', async () => {
    const res = await post('/health/import-samples', {
      type: 'steps',
      samples: [{ date: '2026-01-05', value: -1 }, { date: DAY, value: 800 }, { date: '2026-01-07', value: 0 }],
    });
    expect(res.json()).toMatchObject({ samplesReceived: 3, samplesSkipped: 1, daysAggregated: 1 });
    expect(row()!.steps).toBe(800);
    expect(row('2026-01-05')).toBeUndefined();
    expect(row('2026-01-07')).toBeUndefined();
  });

  it('keeps the latest body weight by timestamp, not by list position', async () => {
    const res = await post('/health/import-samples', {
      type: 'bodyWeight',
      samples: [{ date: `${DAY}T08:00:00`, value: 71 }, { date: `${DAY}T06:00:00`, value: 72 }],
    });
    expect(res.statusCode).toBe(200);
    expect(row()!.body_weight_kg).toBe(71);
  });

  it('on a tie, or with dates and no time, the later sample in the list wins', async () => {
    await post('/health/import-samples', { type: 'leanMass', samples: [{ date: DAY, value: 50 }, { date: DAY, value: 51 }] });
    await post('/health/import-samples', {
      type: 'waist',
      samples: [{ date: `${DAY}T08:00:00`, value: 80 }, { date: `${DAY}T08:00:00`, value: 81 }],
    });
    const r = sqlite.prepare('SELECT lean_mass_kg, waist_cm FROM health_snapshots WHERE date = ?').get(DAY) as { lean_mass_kg: number; waist_cm: number };
    expect(r).toEqual({ lean_mass_kg: 51, waist_cm: 81 });
  });
});

describe('import-apple', () => {
  it('zero steps and weight and negative calories do not overwrite the stored day', async () => {
    seed({ steps: 5000, body_weight_kg: 70, calories: 2000 });
    const res = await importApple([
      rec('StepCount', 'count', DAY, 0),
      rec('BodyMass', 'kg', DAY, 0),
      rec('DietaryEnergyConsumed', 'kcal', DAY, -5),
    ]);
    expect(res.statusCode).toBe(200);
    expect(row()).toMatchObject({ steps: 5000, body_weight_kg: 70, calories: 2000 });
    // The negative reading never counted, so it is not "the latest calories".
    expect(res.json().latestByMetric.calories).toBeUndefined();
    expect(res.json().sampleCounts.calories).toBeUndefined();
  });

  it('a negative reading is left out of a day sum', async () => {
    const res = await importApple([
      rec('DietaryEnergyConsumed', 'kcal', DAY, -500),
      rec('DietaryEnergyConsumed', 'kcal', DAY, 700),
    ]);
    expect(res.statusCode).toBe(200);
    expect(row()!.calories).toBe(700);
  });
});

// Fields pino and Fastify add on their own, dropped before searching.
const NOISE = new Set(['time', 'pid', 'hostname', 'responseTime', 'reqId', 'remotePort']);
function logText(): string {
  return logged
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.stringify(JSON.parse(line), (key, value) => (NOISE.has(key) ? undefined : value)))
    .join('\n');
}

describe('unreadable bodies do not reach the log', () => {
  it('POST /hr-samples logs no preview, but the 400 still has one', async () => {
    const res = await post('/hr-samples', { sampels: [{ t: '2026-01-06T10:00:00Z', bpm: 14377 }] });
    expect(res.statusCode).toBe(400);
    expect(res.json().debug.preview).toContain('14377');
    expect(logText()).toContain('hr-samples: no valid samples');
    expect(logText()).toContain('sampels'); // key names may stay
    expect(logText()).not.toContain('14377');
    expect(logText()).not.toContain('preview');
  });

  it('POST /workout-sessions logs no preview, but the 400 still has one', async () => {
    const res = await post('/workout-sessions', { sesions: [{ externalId: 'x-98765', avgHeartRate: 14377 }] });
    expect(res.statusCode).toBe(400);
    expect(res.json().debug.preview).toContain('14377');
    expect(logText()).toContain('workout-sessions: no parseable sessions');
    expect(logText()).toContain('sesions');
    expect(logText()).not.toContain('14377');
    expect(logText()).not.toContain('98765');
    expect(logText()).not.toContain('preview');
  });
});
