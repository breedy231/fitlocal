// GET /leanout-status carries the intake / maintenance estimate (spec 27).
// Schema comes from migrate.ts on a temp DB, like goals.test.ts.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-leanout-${randomUUID()}.db`);
let app: FastifyInstance;
let dbRef: typeof import('../db.js').db;
let localDate: typeof import('../lib/session-window.js').localDate;
let addDays: typeof import('../lib/session-window.js').addDays;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  dbRef = (await import('../db.js')).db;
  ({ localDate, addDays } = await import('../lib/session-window.js'));
  const { leanoutRoutes } = await import('./leanout.js');
  app = Fastify();
  await app.register(leanoutRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

async function status() {
  const res = await app.inject({ method: 'GET', url: '/leanout-status' });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe('GET /leanout-status intake', () => {
  it('with no data: intake is present, with nulls and a reason', async () => {
    const body = await status();
    expect(body.intake).toEqual({
      windowDays: 28, loggedDays: 0, avgLoggedCalories: null, weightChangeLb: null,
      estimatedMaintenance: null, suggestedTargetCalories: null, reason: 'not_enough_logged_days',
    });
  });

  it('28 days logged at 2,500 kcal with flat weight: maintenance 2,500', async () => {
    const today = localDate();
    for (let offset = 1; offset <= 28; offset++) {
      dbRef.run(sql`INSERT INTO health_snapshots (date, calories, body_weight_kg) VALUES (${addDays(today, -offset)}, 2500, 90)`);
    }
    // Today's partial log must not count.
    dbRef.run(sql`INSERT INTO health_snapshots (date, calories, body_weight_kg) VALUES (${today}, 300, 90)`);
    const body = await status();
    expect(body.intake).toMatchObject({
      loggedDays: 28, avgLoggedCalories: 2500, weightChangeLb: 0,
      estimatedMaintenance: 2500, suggestedTargetCalories: 1900, reason: null,
    });
  });
});
