// POST /import/fitbod (CSV history import) had no test. It writes workouts,
// exercises and sets in bulk, so a wrong grouping or a non-idempotent re-run
// damages the whole history at once.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH. The CSV is made up.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-fitbod-${randomUUID()}.db`);
let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;

const HEADER = 'Date,Exercise,Reps,Weight(kg),Duration(s),Distance(m),Incline,Resistance,isWarmup,Note,multiplier';
const csv = (...lines: string[]) => [HEADER, ...lines].join('\n') + '\n';

const upload = (body: string) =>
  app.inject({ method: 'POST', url: '/import/fitbod', headers: { 'content-type': 'text/csv' }, payload: body });

interface SetRow { date: string; name: string; reps: number | null; weight_kg: number | null; is_warmup: number; duration_seconds: number | null }
const allSets = () =>
  sqlite
    .prepare(
      `SELECT w.date, e.name, s.reps, s.weight_kg, s.is_warmup, s.duration_seconds
         FROM sets s
         JOIN workout_exercises we ON we.id = s.workout_exercise_id
         JOIN workouts w ON w.id = we.workout_id
         JOIN exercises e ON e.id = we.exercise_id
        ORDER BY w.date, we.display_order, s.id`,
    )
    .all() as SetRow[];
const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  const { applyErrorHandler } = await import('../lib/http.js');
  const { importRoutes } = await import('./import.js');
  app = Fastify();
  applyErrorHandler(app);
  // Same parser server.ts registers for CSV uploads.
  app.addContentTypeParser('text/csv', { parseAs: 'string' }, (_req, body, done) => done(null, body));
  await app.register(importRoutes);
  await app.ready();
});

beforeEach(() => {
  sqlite.prepare('DELETE FROM workouts').run();
  sqlite.prepare('DELETE FROM exercises').run();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('POST /import/fitbod', () => {
  const TWO_DAYS = csv(
    '2025-03-03 17:05:00,Fitbod Test Bench Press,10,20,0,0,0,0,true,,1',
    '2025-03-03 17:09:00,Fitbod Test Bench Press,8,60,0,0,0,0,false,,1',
    '2025-03-03 17:13:00,Fitbod Test Bench Press,8,62.5,0,0,0,0,false,,1',
    '2025-03-03 17:25:00,Fitbod Test Cable Row,12,45,0,0,0,0,false,,1',
    '2025-03-05 17:02:00,Fitbod Test Cable Row,12,47.5,0,0,0,0,false,,1',
  );

  it('makes one workout per day, one entry per exercise in file order, one set per row', async () => {
    const res = await upload(TWO_DAYS);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ workoutsCreated: 2, workoutsSkipped: 0, setsCreated: 5 });
    expect(allSets().map(s => [s.date, s.name, s.reps, s.weight_kg, s.is_warmup])).toEqual([
      ['2025-03-03', 'Fitbod Test Bench Press', 10, 20, 1],
      ['2025-03-03', 'Fitbod Test Bench Press', 8, 60, 0],
      ['2025-03-03', 'Fitbod Test Bench Press', 8, 62.5, 0],
      ['2025-03-03', 'Fitbod Test Cable Row', 12, 45, 0],
      ['2025-03-05', 'Fitbod Test Cable Row', 12, 47.5, 0],
    ]);
    expect(count('workout_exercises')).toBe(3);
    // The exercise seen on both days is one catalog row, not two.
    expect(count('exercises')).toBe(2);
  });

  it('uploading the same file again adds nothing', async () => {
    await upload(TWO_DAYS);
    const before = { workouts: count('workouts'), sets: count('sets'), exercises: count('exercises') };
    const again = await upload(TWO_DAYS);
    expect(again.json()).toMatchObject({ workoutsCreated: 0, workoutsSkipped: 2, setsCreated: 0 });
    expect({ workouts: count('workouts'), sets: count('sets'), exercises: count('exercises') }).toEqual(before);
  });

  it('a day that already has a workout in the app is left exactly as it is', async () => {
    const exId = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Fitbod Test Cable Row')").run().lastInsertRowid);
    const wId = Number(sqlite.prepare("INSERT INTO workouts (date, notes) VALUES ('2025-03-05', 'logged by hand')").run().lastInsertRowid);
    const weId = Number(sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id) VALUES (?, ?)').run(wId, exId).lastInsertRowid);
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg) VALUES (?, 9, 50)').run(weId);

    const res = await upload(TWO_DAYS);
    expect(res.json()).toMatchObject({ workoutsCreated: 1, workoutsSkipped: 1, setsCreated: 4 });
    expect(allSets().filter(s => s.date === '2025-03-05').map(s => [s.reps, s.weight_kg])).toEqual([[9, 50]]);
    // The existing catalog row was reused for the other day.
    expect(count('exercises')).toBe(2);
  });

  it('timed work keeps its duration; stretches and foam rolling are left out', async () => {
    const res = await upload(
      csv(
        '2025-03-07 06:30:00,Fitbod Test Plank,0,0,45.4,0,0,0,false,,1',
        '2025-03-07 06:35:00,Fitbod Test Hamstring Stretch,0,0,30,0,0,0,false,,1',
        '2025-03-07 06:36:00,Fitbod Test Foam Roll Quads,0,0,60,0,0,0,false,,1',
        '2025-03-07 06:40:00,Fitbod Test Push Up,15,0,0,0,0,0,false,,1',
      ),
    );
    expect(res.json()).toMatchObject({ workoutsCreated: 1, setsCreated: 2 });
    expect(allSets().map(s => [s.name, s.reps, s.weight_kg, s.duration_seconds])).toEqual([
      ['Fitbod Test Plank', null, null, 45],
      ['Fitbod Test Push Up', 15, null, null], // bodyweight: no weight invented
    ]);
  });

  it('an empty file imports nothing', async () => {
    const res = await upload(csv());
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ workoutsCreated: 0, setsCreated: 0 });
    expect(count('workouts')).toBe(0);
  });

  it('rows whose date is not a real day are skipped and reported; the rest import', async () => {
    const res = await upload(
      csv(
        '2025-03-09 17:00:00,Fitbod Test Bench Press,8,60,0,0,0,0,false,,1',
        '2025-02-30 17:00:00,Fitbod Test Bench Press,8,60,0,0,0,0,false,,1',
        '2025-02-30 17:05:00,Fitbod Test Bench Press,8,60,0,0,0,0,false,,1',
        '03/10/2025 17:00:00,Fitbod Test Cable Row,12,45,0,0,0,0,false,,1',
        ',Fitbod Test Cable Row,12,45,0,0,0,0,false,,1',
      ),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ workoutsCreated: 1, setsCreated: 1, rowsSkippedInvalidDate: 4 });
    expect(res.json().invalidDates).toEqual(['2025-02-30', '03/10/2025', '']);
    expect(allSets().map(s => [s.date, s.name])).toEqual([['2025-03-09', 'Fitbod Test Bench Press']]);
    expect(sqlite.prepare('SELECT date FROM workouts').all()).toEqual([{ date: '2025-03-09' }]);
    // No catalog row is made for an exercise that only appeared on skipped rows.
    expect(count('exercises')).toBe(1);
  });

  it('a clean file reports no skipped rows', async () => {
    const res = await upload(TWO_DAYS);
    expect(res.json()).toMatchObject({ rowsSkippedInvalidDate: 0, invalidDates: [] });
  });

  // OPEN QUESTION, not a confirmed bug: the workout date is the text before the
  // first space of the Date column, so an offset such as "+0000" is ignored. If
  // real Fitbod exports carry UTC timestamps, evening sessions are filed under
  // the next day. But history already imported was filed under this rule, and
  // the import dedupes by date, so changing it would duplicate sessions on a
  // re-import. Needs a sample export before anything is decided. (For health
  // samples, health.ingest.test.ts pins "the date written in the sample".)
  it.todo('decide which day a row with a UTC offset in its Date column belongs to');
});
