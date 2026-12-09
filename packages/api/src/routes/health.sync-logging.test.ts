// POST /health/sync must not write health values to the log: Fly keeps and
// ships the log stream. Field names, dates and counts are fine; numbers are not.
// The logger is captured through a stream. Schema comes from migrate.ts on a
// temp DB. Values are made up, and chosen so they can't match a timestamp,
// pid, port or row id by accident.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-health-log-${randomUUID()}.db`);
let app: FastifyInstance;
let logged = '';

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  await import('../db.js');
  const { healthRoutes } = await import('./health.js');
  app = Fastify({
    logger: { level: 'trace', stream: { write: (line: string) => void (logged += line) } },
  });
  await app.register(healthRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

beforeEach(() => {
  logged = '';
});

// Sent values, and what each is stored as (lbs → kg, inches → cm).
const PAYLOAD = {
  bodyWeightLbs: 187.654,
  hrv: 61.237,
  restingHr: 58.913,
  sleepHours: 7.321,
  steps: 98765,
  calories: 2345.67,
  proteinG: 176.54,
  bodyFatPct: 18.765,
  leanMassLbs: 151.234,
  waistIn: 34.567,
};

function expectNoValues(row: Record<string, unknown>) {
  const secrets = new Set<string>();
  for (const v of Object.values(PAYLOAD)) secrets.add(String(v));
  for (const [k, v] of Object.entries(row)) {
    if (k !== 'id' && k !== 'date' && typeof v === 'number') secrets.add(String(v));
  }
  expect(secrets.size).toBeGreaterThanOrEqual(Object.keys(PAYLOAD).length);
  for (const secret of secrets) expect(logged, `log contains ${secret}`).not.toContain(secret);
}

describe('POST /health/sync logging', () => {
  it('logs field names but no values when it inserts a row', async () => {
    const res = await app.inject({ method: 'POST', url: '/health/sync', payload: PAYLOAD });
    expect(res.statusCode).toBe(201);
    // The capture works and the useful part of the log line is still there.
    expect(logged).toContain('health/sync inserted new row');
    expect(logged).toContain('"present":[');
    expect(logged).toContain('bodyWeightKg');
    expectNoValues(res.json());
  });

  it('logs no values when it updates the existing row', async () => {
    const res = await app.inject({ method: 'POST', url: '/health/sync', payload: PAYLOAD });
    expect(res.statusCode).toBe(200);
    expect(logged).toContain('health/sync updated existing row');
    expectNoValues(res.json());
  });

  it('logs the names of unknown fields, not their values', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/health/sync',
      payload: { steps: 98765, moodNote: 'private-note-4f9c' },
    });
    expect(res.statusCode).toBe(200);
    expect(logged).toContain('moodNote');
    expect(logged).not.toContain('private-note-4f9c');
    expect(logged).not.toContain('98765');
  });
});
