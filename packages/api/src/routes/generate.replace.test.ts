// GET /generate-workout/replace: swap alternatives never include a stretch or
// foam-roll move (spec 18). Schema comes from migrate.ts on a temp DB.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-replace-${randomUUID()}.db`);

let app: FastifyInstance;
let hipThrustId: number;
let wallSlideId: number;
let treadmillId: number;
let sqlite: import('better-sqlite3').Database;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const dbMod = await import('../db.js');
  sqlite = dbMod.sqlite;
  const add = (name: string) => Number(sqlite.prepare('INSERT INTO exercises (name) VALUES (?)').run(name).lastInsertRowid);
  hipThrustId = add('Replace Test Hip Thrust');
  add('Replace Test Glute Bridge');
  add('Replace Test Foam Roll Glutes'); // maps to glutes by name; a stretch, not a lift
  wallSlideId = add('Replace Test Wall Slide Stretch'); // no muscle: only the any-exercise fallback could offer it
  treadmillId = add('Replace Test Treadmill');
  add('Replace Test Elliptical');
  add('Replace Test Rowing Machine');
  const { generateRoutes } = await import('./generate.js');
  app = Fastify();
  await app.register(generateRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

async function alternativesFor(exerciseId: number): Promise<string[]> {
  const res = await app.inject({ method: 'GET', url: `/generate-workout/replace?exerciseId=${exerciseId}` });
  expect(res.statusCode).toBe(200);
  return res.json().alternatives.map((a: { name: string }) => a.name);
}

describe('GET /generate-workout/replace and mobility moves', () => {
  it('never offers a foam-roll move as a muscle-matched alternative', async () => {
    const names = await alternativesFor(hipThrustId);
    expect(names).toContain('Replace Test Glute Bridge');
    expect(names.some(n => /foam roll/i.test(n))).toBe(false);
  });

  it('never offers a stretch from the any-exercise fallback either', async () => {
    // Swapping the wall slide: no muscles, so the day-type muscles apply and the
    // route may fall back to "any exercise". A stretch must not come back.
    const names = await alternativesFor(wallSlideId);
    expect(names.length).toBeGreaterThan(0);
    expect(names.some(n => /stretch|foam roll/i.test(n))).toBe(false);
  });
});

// Swapping a cardio exercise used to hard-code isCardio: false with no
// duration, so the swap came back as a 3-set strength exercise.
describe('GET /generate-workout/replace for a cardio exercise', () => {
  const cardioAlts = async (query = '') => {
    const res = await app.inject({ method: 'GET', url: `/generate-workout/replace?exerciseId=${treadmillId}${query}` });
    expect(res.statusCode).toBe(200);
    return res.json().alternatives as Array<Record<string, unknown>>;
  };

  it('returns cardio alternatives as one set with a duration, like the generator builds cardio', async () => {
    const alts = await cardioAlts();
    expect(alts.map((a) => a.name).sort()).toEqual(['Replace Test Elliptical', 'Replace Test Rowing Machine']);
    for (const a of alts) {
      expect(a).toMatchObject({ isCardio: true, suggestedSets: 1, suggestedReps: 1, suggestedWeightKg: 0, suggestedDurationSec: 900 });
      expect(a.progression).toBeUndefined();
      expect(a.repRange).toBeUndefined();
    }
  });

  it('uses the session length for the duration when one is given', async () => {
    const alts = await cardioAlts('&duration=90');
    expect(alts.every((a) => a.suggestedDurationSec === 1500)).toBe(true);
  });

  it('strength alternatives are unchanged: not cardio, no duration', async () => {
    const res = await app.inject({ method: 'GET', url: `/generate-workout/replace?exerciseId=${hipThrustId}` });
    const alts = res.json().alternatives as Array<Record<string, unknown>>;
    expect(alts.length).toBeGreaterThan(0);
    for (const a of alts) {
      expect(a.isCardio).toBe(false);
      expect(a.suggestedDurationSec).toBeUndefined();
      expect(a.repRange).toBeDefined();
    }
  });
});
