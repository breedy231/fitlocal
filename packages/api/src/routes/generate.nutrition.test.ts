// GET /generate-workout: the calorie-deficit volume trim. It used to compare
// calories logged SO FAR today with full-day maintenance, so a morning workout
// (breakfast only) read as a huge deficit and lost up to 20% of its sets. It
// now uses the average deficit of the last 7 complete local days.
// Schema comes from migrate.ts on a temp DB; all numbers are made up.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-gen-nutrition-${randomUUID()}.db`);
const MAINTENANCE = 2500;

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let today: string;
let addDays: (date: string, days: number) => string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const dbMod = await import('../db.js');
  sqlite = dbMod.sqlite;
  const dates = await import('../lib/dates.js');
  today = dates.localDate();
  addDays = dates.addDays;
  sqlite.prepare('INSERT INTO exercises (name) VALUES (?)').run('Nutrition Test Treadmill');
  for (const name of ['Nutrition Test Bench Press', 'Nutrition Test Overhead Press', 'Nutrition Test Triceps Pushdown', 'Nutrition Test Chest Fly']) {
    sqlite.prepare('INSERT INTO exercises (name) VALUES (?)').run(name);
  }
  sqlite.prepare('DELETE FROM user_goals').run();
  sqlite.prepare('INSERT INTO user_goals (maintenance_calories) VALUES (?)').run(MAINTENANCE);
  const { generateRoutes } = await import('./generate.js');
  app = Fastify();
  await app.register(generateRoutes);
  await app.ready();
});

beforeEach(() => {
  sqlite.prepare('DELETE FROM health_snapshots').run();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

/** Log calories for a day; daysAgo 0 is today. */
function logCalories(daysAgo: number, calories: number | null) {
  sqlite.prepare('INSERT INTO health_snapshots (date, calories) VALUES (?, ?)').run(addDays(today, -daysAgo), calories);
}

async function generate() {
  const res = await app.inject({ method: 'GET', url: '/generate-workout?dayType=push' });
  expect(res.statusCode).toBe(200);
  const body = res.json() as { volumeReductionPct?: number; exercises: { name: string; isCardio: boolean; suggestedSets: number }[] };
  const strengthSets = body.exercises.filter((e) => !e.isCardio).map((e) => e.suggestedSets);
  expect(strengthSets.length).toBeGreaterThan(0);
  const cardioSets = body.exercises.filter((e) => e.isCardio).map((e) => e.suggestedSets);
  return { reduction: body.volumeReductionPct, strengthSets, cardioSets };
}

describe('GET /generate-workout calorie-deficit volume trim', () => {
  it('a mid-morning partial day does not reduce sets when the past week was at maintenance', async () => {
    const baseline = await generate();
    expect(baseline.reduction).toBeUndefined();

    for (let d = 1; d <= 7; d++) logCalories(d, MAINTENANCE);
    logCalories(0, 400); // breakfast only, so far today
    const morning = await generate();
    expect(morning.reduction).toBeUndefined();
    expect(morning.strengthSets).toEqual(baseline.strengthSets);
  });

  it('today is never part of the average, even with no other data', async () => {
    logCalories(0, 400);
    expect((await generate()).reduction).toBeUndefined();
  });

  it('a sustained week-long deficit does reduce sets (30% under maintenance: the full 20%, floor of 2 sets)', async () => {
    const baseline = await generate();
    for (let d = 1; d <= 7; d++) logCalories(d, MAINTENANCE * 0.7);
    logCalories(0, MAINTENANCE); // a big day today changes nothing
    const cut = await generate();
    expect(cut.reduction).toBe(20);
    expect(cut.strengthSets).toEqual(baseline.strengthSets.map((s) => Math.max(2, Math.round(s * 0.8))));
    expect(cut.strengthSets.some((s, i) => s < baseline.strengthSets[i])).toBe(true);
  });

  // The 2-set floor is a minimum for trimmed strength work. Applied blindly it
  // raised a one-set exercise to two: the single cardio block became 2 blocks.
  it('the 2-set floor never adds sets: a one-set cardio block stays one set', async () => {
    const baseline = await generate();
    expect(baseline.cardioSets.length).toBeGreaterThan(0);
    expect(baseline.cardioSets.every((s) => s === 1)).toBe(true);
    for (let d = 1; d <= 7; d++) logCalories(d, MAINTENANCE * 0.7);
    const cut = await generate();
    expect(cut.reduction).toBe(20);
    expect(cut.cardioSets).toEqual(baseline.cardioSets);
  });

  it('uses the average: one very low day in a week at maintenance is not a deficit', async () => {
    for (let d = 2; d <= 7; d++) logCalories(d, MAINTENANCE);
    logCalories(1, MAINTENANCE * 0.5); // average deficit about 7%
    expect((await generate()).reduction).toBeUndefined();
  });

  it('fewer than 3 days with a calorie value: no reduction, however low they are', async () => {
    logCalories(1, 1000);
    logCalories(2, 1000);
    logCalories(3, null); // a snapshot with no calorie value does not count
    logCalories(4, 0);
    expect((await generate()).reduction).toBeUndefined();

    logCalories(5, 1000); // third day with a value
    expect((await generate()).reduction).toBe(20);
  });

  it('days older than the 7-day window do not count', async () => {
    for (const d of [8, 9, 10, 11]) logCalories(d, 1000);
    logCalories(1, 1000);
    logCalories(2, 1000);
    expect((await generate()).reduction).toBeUndefined();
  });

  it('a day cannot be stored twice, so it cannot count twice', async () => {
    logCalories(1, MAINTENANCE * 0.7);
    logCalories(2, MAINTENANCE * 0.7);
    expect(() => logCalories(2, MAINTENANCE * 0.7)).toThrow(/UNIQUE/);
    expect((await generate()).reduction).toBeUndefined();
  });
});
