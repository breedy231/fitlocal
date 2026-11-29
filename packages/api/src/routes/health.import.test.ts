// POST /health/import-apple reports expected metrics that went quiet (#90).
// Schema comes from migrate.ts on a temp DB. Values are made up.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-health-import-${randomUUID()}.db`);
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'fitlocal-hk-route-'));
let app: FastifyInstance;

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

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  await import('../db.js');
  const { healthRoutes } = await import('./health.js');
  app = Fastify();
  app.addContentTypeParser('application/zip', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  await app.register(healthRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  fs.rmSync(WORK, { recursive: true, force: true });
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('POST /health/import-apple', () => {
  it('lists metrics with no data in the last 14 days of the export', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/health/import-apple',
      headers: { 'content-type': 'application/zip' },
      payload: zipOf([
        rec('BodyMass', 'lb', '2026-06-24', 200),
        rec('DietaryEnergyConsumed', 'kcal', '2026-06-24', 2000),
        rec('StepCount', 'count', '2026-11-09', 5000),
        rec('HeartRateVariabilitySDNN', 'ms', '2026-11-09', 40),
        rec('RestingHeartRate', 'count/min', '2026-11-09', 55),
        rec('DietaryProtein', 'g', '2026-11-10', 100),
      ]),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.missingMetrics.map((m: { metric: string }) => m.metric)).toEqual(['bodyWeight', 'calories', 'sleep']);
    expect(body.missingMetrics[0]).toEqual({
      metric: 'bodyWeight', latestDate: '2026-06-24', windowStart: '2026-10-28', windowEnd: '2026-11-10',
    });
  });
});

describe('leanness metrics (#132)', () => {
  it('imports body fat (fraction → %), lean mass (lb → kg) and waist (in → cm)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/health/import-apple',
      headers: { 'content-type': 'application/zip' },
      payload: zipOf([
        rec('BodyFatPercentage', '%', '2026-12-01', 0.2),
        rec('LeanBodyMass', 'lb', '2026-12-01', 150),
        rec('WaistCircumference', 'in', '2026-12-01', 34),
      ]),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().latestByMetric).toMatchObject({ bodyFat: '2026-12-01', leanMass: '2026-12-01', waist: '2026-12-01' });
    const rows = (await app.inject({ method: 'GET', url: '/health-snapshots' })).json();
    const day = rows.find((r: { date: string }) => r.date === '2026-12-01');
    expect(day.bodyFatPct).toBe(20);
    expect(day.leanMassKg).toBeCloseTo(68.04, 1);
    expect(day.waistCm).toBe(86.4);
  });

  it('import-samples accepts bodyFat as a fraction or a percent, and drops junk', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/health/import-samples',
      payload: { type: 'bodyFat', samples: [
        { date: '2026-12-02', value: 0.185 },
        { date: '2026-12-03', value: 18 },
        { date: '2026-12-04', value: 250 },
      ] },
    });
    expect(res.statusCode).toBe(200);
    const rows = (await app.inject({ method: 'GET', url: '/health-snapshots' })).json();
    const byDate = Object.fromEntries(rows.map((r: { date: string; bodyFatPct: number | null }) => [r.date, r.bodyFatPct]));
    expect(byDate['2026-12-02']).toBe(18.5);
    expect(byDate['2026-12-03']).toBe(18);
    expect(byDate['2026-12-04']).toBeUndefined();
  });
});

