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

interface SetRow { date: string; name: string; reps: number | null; weight_kg: number | null; is_warmup: number; duration_seconds: number | null; distance_meters: number | null; resistance: number | null }
const allSets = () =>
  sqlite
    .prepare(
      `SELECT w.date, e.name, s.reps, s.weight_kg, s.is_warmup, s.duration_seconds, s.distance_meters, s.resistance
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

  // Decided 2026-12-13 (spec 47): the date is the text before the first space, so a
  // UTC offset is ignored. History is already imported under this rule and the
  // import dedupes by date; changing it would duplicate sessions on a re-import.
  it('files a row under the text before the first space, ignoring a UTC offset', async () => {
    const res = await upload(csv('2025-03-09 23:40:00 +0000,Fitbod Test Bench Press,8,60,0,0,0,0,false,,1'));
    expect(res.json()).toMatchObject({ rowsSkippedInvalidDate: 0 });
    expect(allSets().map((s) => s.date)).toEqual(['2025-03-09']);
  });

  // Decided (spec a17): the CSV's multiplier column is not imported on purpose.
  // Every imported set keeps the column default of 1.
  it("ignores the CSV's multiplier: the stored set keeps multiplier 1", async () => {
    const res = await upload(csv('2025-03-10 17:00:00,Fitbod Test Bench Press,8,60,0,0,0,0,false,,2'));
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ workoutsCreated: 1, setsCreated: 1 });
    expect(sqlite.prepare('SELECT multiplier FROM sets').all()).toEqual([{ multiplier: 1 }]);
  });

  describe('cardio rows', () => {
    it('keep minutes in reps, plus distance and resistance', async () => {
      const res = await upload(
        csv(
          '2025-03-11 06:30:00,Fitbod Test Treadmill,0,0,1800,5000,0,3,false,,1',
          '2025-03-11 07:10:00,Fitbod Test Elliptical,0,0,20,0,0,0,false,,1',
        ),
      );
      expect(res.statusCode).toBe(201);
      expect(allSets().map(s => [s.name, s.reps, s.duration_seconds, s.distance_meters, s.resistance])).toEqual([
        ['Fitbod Test Treadmill', 30, 1800, 5000, 3],
        // Under half a minute still counts as one; a zero distance or resistance is stored as null.
        ['Fitbod Test Elliptical', 1, 20, null, null],
      ]);
    });

    it('a timed non-cardio set keeps reps null', async () => {
      await upload(csv('2025-03-12 06:30:00,Fitbod Test Plank,0,0,90,0,0,0,false,,1'));
      expect(allSets().map(s => [s.reps, s.duration_seconds])).toEqual([[null, 90]]);
    });

    it('a cardio row that already has reps keeps them', async () => {
      await upload(csv('2025-03-13 06:30:00,Fitbod Test Treadmill,12,0,1800,0,0,0,false,,1'));
      expect(allSets().map(s => [s.reps, s.duration_seconds])).toEqual([[12, null]]);
    });
  });

  describe('a file that is not a Fitbod export', () => {
    const MSG = { error: "This doesn't look like a Fitbod CSV export" };

    it('without the Date and Exercise columns answers 400 and writes nothing', async () => {
      const res = await upload('Name,Reps\nBench Press,8\n');
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual(MSG);
      const noExercise = await upload('Date,Reps\n2025-03-03,8\n');
      expect(noExercise.statusCode).toBe(400);
      expect(count('workouts')).toBe(0);
      expect(count('exercises')).toBe(0);
    });

    it('with a broken quote answers 400 and writes nothing', async () => {
      const res = await upload(csv('2025-03-03 17:05:00,"Fitbod Test Bench Press,10,20,0,0,0,0,false,,1'));
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual(MSG);
      expect(count('workouts')).toBe(0);
    });

    it('with a row of the wrong width answers 400 and writes nothing', async () => {
      const res = await upload(csv('2025-03-03 17:05:00,Fitbod Test Bench Press,10', '2025-03-04 17:05:00,Fitbod Test Cable Row,8,20,0,0,0,0,false,,1'));
      expect(res.statusCode).toBe(400);
      expect(count('workouts')).toBe(0);
    });

    it('saved with a byte-order mark still imports', async () => {
      const res = await upload('\uFEFF' + TWO_DAYS);
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ workoutsCreated: 2, setsCreated: 5 });
    });

    it('a header-only file still answers 201 with nothing imported', async () => {
      const res = await upload(HEADER + '\n');
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ workoutsCreated: 0, setsCreated: 0 });
    });
  });
});
