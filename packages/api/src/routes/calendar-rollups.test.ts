// Routes that roll workouts up by calendar week or month had no tests:
// /weekly-goals, /training-load, /deload-check, /challenges/current,
// /achievements and the active-program pointer. They all depend on "today",
// which is the user's America/Chicago date while the server clock is UTC, so
// each is pinned here at a Central evening, when the two dates differ.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH. All data is made up,
// on dates in 2098-2100 (2099 has the same weekdays as 2026).
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-rollups-${randomUUID()}.db`);
const ORIGINAL_TZ = process.env.TZ;

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let liftId: number;

beforeAll(async () => {
  process.env.TZ = 'UTC';
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  liftId = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Rollup Test Deadlift')").run().lastInsertRowid);
  const { applyErrorHandler } = await import('../lib/http.js');
  const { recoveryRoutes } = await import('./recovery.js');
  const { challengeRoutes } = await import('./challenges.js');
  const { achievementRoutes } = await import('./achievements.js');
  const { programRoutes } = await import('./programs.js');
  const { reportRoutes } = await import('./reports.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(recoveryRoutes);
  await app.register(challengeRoutes);
  await app.register(achievementRoutes);
  await app.register(programRoutes);
  await app.register(reportRoutes);
  await app.ready();
});

beforeEach(() => {
  for (const table of ['workouts', 'challenges', 'achievements', 'user_goals', 'active_program', 'programs']) {
    sqlite.prepare(`DELETE FROM ${table}`).run();
  }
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

function freeze(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

// One workout on `date` with `sets` working sets of reps x weightKg (default 10 x 10 kg = 100 kg each).
function logWorkout(date: string, sets = 1, reps = 10, weightKg = 10, effort: number | null = null): number {
  const workoutId = Number(sqlite.prepare('INSERT INTO workouts (date, effort_rating) VALUES (?, ?)').run(date, effort).lastInsertRowid);
  const weId = Number(
    sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)').run(workoutId, liftId).lastInsertRowid,
  );
  for (let i = 0; i < sets; i++) {
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, ?, ?, 1)').run(weId, reps, weightKg);
  }
  return weId;
}

const get = async (url: string) => {
  const res = await app.inject({ method: 'GET', url });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};

describe('GET /weekly-goals (Mon-Sun week, Central)', () => {
  // Week of Mon Dec 7 - Sun Dec 13, 2099. The three weeks before it:
  function seedPriorWeeks() {
    for (const date of ['2099-11-16', '2099-11-18', '2099-11-20']) logWorkout(date, 10); // 3 days, 30 sets
    for (const date of ['2099-11-23', '2099-11-25', '2099-11-27', '2099-11-29']) logWorkout(date, 10); // 4 days, 40 sets
    for (const date of ['2099-11-30', '2099-12-02', '2099-12-04', '2099-12-05', '2099-12-06']) logWorkout(date, 10); // 5 days, 50 sets
  }

  it('on Sunday evening the week still runs Monday to Sunday, and Sunday counts in it', async () => {
    seedPriorWeeks();
    logWorkout('2099-12-07', 8); // Monday
    const sunday = logWorkout('2099-12-13', 6); // Sunday
    // Warm-ups and empty rows are not working sets.
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed) VALUES (?, 10, 5, 1, 1)').run(sunday);
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, 0, 0, 1)').run(sunday);

    freeze('2099-12-14T03:00:00Z'); // 9 pm CST on Sunday Dec 13; UTC says Monday
    const goals = await get('/weekly-goals');
    expect(goals.consistency).toEqual({ current: 2, target: 4 }); // prior weeks: 3, 4, 5 days
    expect(goals.volume).toEqual({ current: 14, target: 40 }); // prior weeks: 30, 40, 50 sets
    expect(goals.recovery.target).toBe(100);
  });

  it('on Monday morning a new week starts at zero and last week moves into the baseline', async () => {
    seedPriorWeeks();
    logWorkout('2099-12-07', 8);
    logWorkout('2099-12-13', 6);
    freeze('2099-12-14T14:00:00Z'); // 8 am CST on Monday Dec 14
    const goals = await get('/weekly-goals');
    expect(goals.consistency.current).toBe(0);
    expect(goals.volume.current).toBe(0);
    // Baseline is now the four weeks Nov 16 - Dec 13: 3, 4, 5 and 2 days.
    expect(goals.consistency.target).toBe(Math.round((3 + 4 + 5 + 2) / 4));
    expect(goals.volume.target).toBe(Math.round((30 + 40 + 50 + 14) / 4));
  });

  it('two workouts on one day are one training day', async () => {
    logWorkout('2099-12-08', 3);
    logWorkout('2099-12-08', 2);
    freeze('2099-12-09T18:00:00Z');
    const goals = await get('/weekly-goals');
    expect(goals.consistency.current).toBe(1);
    expect(goals.volume.current).toBe(5);
  });

  it('with no history it falls back to default targets instead of dividing by zero', async () => {
    freeze('2099-12-09T18:00:00Z');
    const goals = await get('/weekly-goals');
    expect(goals).toMatchObject({ volume: { current: 0, target: 60 }, consistency: { current: 0, target: 4 } });
  });
});

describe('GET /training-load', () => {
  it('is steady at zero with no workouts', async () => {
    freeze('2099-12-09T18:00:00Z');
    expect(await get('/training-load')).toEqual({ label: 'steady', ratio: 1, currentLoad: 0, baselineLoad: 0 });
  });

  it("counts a workout dated today (Central) as today's load in the evening", async () => {
    logWorkout('2099-12-09', 10); // 10 x (10 reps x 10 kg) = 1000 kg
    freeze('2099-12-10T02:30:00Z'); // 8:30 pm CST on Dec 9
    const load = await get('/training-load');
    // Today's volume enters the 7-day EWMA at full weight (alpha = 0.25). Read
    // as "yesterday" it would already have decayed to 188.
    expect(load.currentLoad).toBe(250);
    expect(load.label).toBe('above'); // training with no baseline
  });

  it('scales volume by the effort rating and compares with the 28 days before', async () => {
    // Baseline window: one 1000 kg session 28 days before "today".
    logWorkout('2099-11-11', 10);
    // Current window: the same session today at effort 10 counts double.
    logWorkout('2099-12-09', 10, 10, 10, 10);
    freeze('2099-12-09T18:00:00Z');
    const load = await get('/training-load');
    expect(load.baselineLoad).toBe(250);
    expect(load.currentLoad).toBe(500);
    expect(load.ratio).toBe(2);
    expect(load.label).toBe('well_above');
  });

  it('reads as well below after a layoff', async () => {
    for (const date of ['2099-10-26', '2099-10-28', '2099-10-30', '2099-11-02', '2099-11-04', '2099-11-06', '2099-11-09']) {
      logWorkout(date, 10);
    }
    freeze('2099-12-09T18:00:00Z');
    const load = await get('/training-load');
    expect(load.baselineLoad).toBeGreaterThan(0);
    expect(load.currentLoad).toBe(0);
    expect(load.label).toBe('well_below');
  });
});

describe('GET /deload-check', () => {
  // Only finished Mon-Sun weeks count; the current week is left out. Tests freeze
  // on a Monday or later after the newest seeded week so that week is finished.
  // One workout per week on the given dates, each `sets` x 100 kg.
  const seedWeeks = (weeks: [string, number][]) => {
    for (const [date, sets] of weeks) logWorkout(date, sets);
  };

  it('needs three weeks of data', async () => {
    seedWeeks([['2099-06-08', 10], ['2099-06-15', 20]]);
    freeze('2099-06-22T18:00:00Z');
    const res = await get('/deload-check');
    expect(res).toMatchObject({ suggest: false, consecutiveWeeks: 0 });
  });

  it('suggests a deload after four straight weeks of rising volume', async () => {
    // Mondays May 18 - Jun 15, 2099.
    seedWeeks([['2099-05-18', 10], ['2099-05-25', 20], ['2099-06-01', 30], ['2099-06-08', 40], ['2099-06-15', 50]]);
    freeze('2099-06-22T18:00:00Z');
    const res = await get('/deload-check');
    expect(res.consecutiveWeeks).toBe(4);
    expect(res.suggest).toBe(true);
    expect(res.isInCut).toBe(false);
    expect(res.message).toMatch(/4 straight weeks/);
    expect(res.weeklyVolumes.map((w: { volume: number }) => w.volume)).toEqual([1000, 2000, 3000, 4000, 5000]);
  });

  it('a workout dated after this week (a mistyped date) cannot change the answer', async () => {
    const rising: [string, number][] = [['2099-05-18', 10], ['2099-05-25', 20], ['2099-06-01', 30], ['2099-06-08', 40], ['2099-06-15', 50]];
    seedWeeks(rising);
    freeze('2099-06-22T18:00:00Z');
    const without = await get('/deload-check');
    expect(without.consecutiveWeeks).toBe(4);

    // Three weeks after the current week (Mon Jun 22): Mon Jul 13.
    logWorkout('2099-07-13', 5);
    const withFuture = await get('/deload-check');
    expect(withFuture.suggest).toBe(true);
    expect(withFuture.consecutiveWeeks).toBe(without.consecutiveWeeks);
    expect(withFuture).toEqual(without);
  });

  it('three rising weeks are not enough normally, but are in a cut or lean-out', async () => {
    seedWeeks([['2099-05-25', 30], ['2099-06-01', 20], ['2099-06-08', 30], ['2099-06-15', 40], ['2099-06-22', 50]]);
    freeze('2099-06-29T18:00:00Z');
    const normal = await get('/deload-check');
    expect(normal).toMatchObject({ consecutiveWeeks: 3, suggest: false, message: null });

    sqlite.prepare("INSERT INTO user_goals (cut_start_date, cut_end_date) VALUES ('2099-06-01', '2099-07-31')").run();
    const cut = await get('/deload-check');
    expect(cut).toMatchObject({ consecutiveWeeks: 3, suggest: true, isInCut: true });
    expect(cut.message).toMatch(/calorie deficit/);

    sqlite.prepare("UPDATE user_goals SET cut_start_date = NULL, cut_end_date = NULL, goal_mode = 'leanout'").run();
    expect(await get('/deload-check')).toMatchObject({ suggest: true, isInCut: true });
  });

  it('a week where volume dropped resets the count', async () => {
    seedWeeks([['2099-05-18', 10], ['2099-05-25', 20], ['2099-06-01', 30], ['2099-06-08', 25], ['2099-06-15', 50]]);
    freeze('2099-06-22T18:00:00Z');
    expect(await get('/deload-check')).toMatchObject({ consecutiveWeeks: 1, suggest: false });
  });

  it('a skipped week resets the streak instead of being stepped over', async () => {
    // Mondays May 18 - Jun 15, 2099; the week of May 25 has no training.
    seedWeeks([['2099-05-18', 10], ['2099-06-01', 12], ['2099-06-08', 14], ['2099-06-15', 16]]);
    freeze('2099-06-24T18:00:00Z');
    const res = await get('/deload-check');
    // E over D and D over C count; C over the empty week does not.
    expect(res.consecutiveWeeks).toBe(2);
    expect(res.suggest).toBe(false);
    expect(res.message).toBeNull();
  });

  it('a skipped week in the middle leaves only the weeks after it in the streak', async () => {
    seedWeeks([['2099-05-11', 10], ['2099-05-18', 12], ['2099-05-25', 14], ['2099-06-08', 15], ['2099-06-15', 16]]);
    freeze('2099-06-22T18:00:00Z');
    expect(await get('/deload-check')).toMatchObject({ consecutiveWeeks: 1, suggest: false });
  });

  it('lists a skipped week in weeklyVolumes with volume 0', async () => {
    seedWeeks([['2099-05-18', 10], ['2099-06-01', 12], ['2099-06-08', 14]]);
    freeze('2099-06-15T18:00:00Z');
    const res = await get('/deload-check');
    expect(res.weeklyVolumes).toEqual([
      { week: '2099-05-18', volume: 1000 },
      { week: '2099-05-25', volume: 0 },
      { week: '2099-06-01', volume: 1200 },
      { week: '2099-06-08', volume: 1400 },
    ]);
  });

  it('the three-weeks-of-data check counts weeks with data, not skipped ones', async () => {
    seedWeeks([['2099-05-18', 10], ['2099-06-08', 20]]); // 4 calendar weeks, 2 with data
    freeze('2099-06-15T18:00:00Z');
    expect(await get('/deload-check')).toMatchObject({ suggest: false, consecutiveWeeks: 0 });
  });

  it('warm-up sets do not count as volume, and a Sunday belongs to the week that started the Monday before', async () => {
    const we = logWorkout('2099-06-01', 10);
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed) VALUES (?, 10, 100, 1, 1)').run(we);
    logWorkout('2099-06-07', 5); // Sunday of the same week
    seedWeeks([['2099-06-08', 20], ['2099-06-15', 30]]);
    freeze('2099-06-22T18:00:00Z');
    const res = await get('/deload-check');
    expect(res.weeklyVolumes.map((w: { volume: number }) => w.volume)).toEqual([1500, 2000, 3000]);
  });

  // %W week numbers restart on Jan 1 and used to split this week in two.
  it('the week that contains New Year is one week, not two half weeks', async () => {
    seedWeeks([['2099-12-14', 10], ['2099-12-21', 20]]);
    logWorkout('2099-12-30', 15); // Wednesday
    logWorkout('2100-01-02', 15); // Saturday, same Mon-Sun week: 3000 kg in total
    seedWeeks([['2100-01-04', 40], ['2100-01-11', 50]]);
    freeze('2100-01-18T18:00:00Z');
    const res = await get('/deload-check');
    expect(res.weeklyVolumes.map((w: { volume: number }) => w.volume)).toEqual([1000, 2000, 3000, 4000, 5000]);
    expect(res.consecutiveWeeks).toBe(4);
    expect(res.suggest).toBe(true);
    // Each week is labelled by its Monday.
    expect(res.weeklyVolumes.map((w: { week: string }) => w.week)).toEqual([
      '2099-12-14', '2099-12-21', '2099-12-28', '2100-01-04', '2100-01-11',
    ]);
  });

  describe('the current, unfinished week is left out', () => {
    // 2099-06-15 is a Monday. Four rising finished weeks, then the current week.
    const finished: [string, number][] = [['2099-05-18', 10], ['2099-05-25', 20], ['2099-06-01', 30], ['2099-06-08', 40]];
    const volumes = (res: { weeklyVolumes: { volume: number }[] }) => res.weeklyVolumes.map(w => w.volume);

    it('a big current week does not extend the count (Tuesday)', async () => {
      seedWeeks([...finished, ['2099-06-15', 50]]);
      freeze('2099-06-16T18:00:00Z');
      const res = await get('/deload-check');
      expect(res.consecutiveWeeks).toBe(3);
      expect(res.suggest).toBe(false);
      expect(volumes(res)).toEqual([1000, 2000, 3000, 4000]);
      expect(res.weeklyVolumes.map((w: { week: string }) => w.week)).not.toContain('2099-06-15');
    });

    it('a tiny current week does not break the count (quiet Monday)', async () => {
      seedWeeks([...finished, ['2099-06-15', 1]]);
      freeze('2099-06-16T18:00:00Z');
      const res = await get('/deload-check');
      expect(res.consecutiveWeeks).toBe(3);
      expect(volumes(res)).toEqual([1000, 2000, 3000, 4000]);
    });

    it('Sunday is still the current week; the next Monday counts it', async () => {
      seedWeeks([...finished, ['2099-06-15', 50]]);
      freeze('2099-06-16T18:00:00Z');
      const tuesday = await get('/deload-check');
      freeze('2099-06-21T18:00:00Z');
      const sunday = await get('/deload-check');
      expect(sunday).toEqual(tuesday);

      freeze('2099-06-22T18:00:00Z');
      const monday = await get('/deload-check');
      expect(monday.consecutiveWeeks).toBe(4);
      expect(monday.suggest).toBe(true);
      expect(volumes(monday)).toEqual([1000, 2000, 3000, 4000, 5000]);
    });

    it('uses the Chicago date: 10 pm Sunday (CDT) is still the current week even though UTC says Monday', async () => {
      seedWeeks([...finished, ['2099-06-15', 50]]);
      freeze('2099-06-22T03:00:00Z');
      const res = await get('/deload-check');
      expect(res.consecutiveWeeks).toBe(3);
      expect(volumes(res)).toEqual([1000, 2000, 3000, 4000]);
    });

    it('needs 3 finished weeks with data; a current week does not make up the difference', async () => {
      seedWeeks([['2099-06-01', 10], ['2099-06-08', 20], ['2099-06-15', 30]]);
      freeze('2099-06-16T18:00:00Z');
      expect(await get('/deload-check')).toMatchObject({ suggest: false, consecutiveWeeks: 0 });

      // Exactly three finished weeks: the rest of the logic runs.
      seedWeeks([['2099-05-25', 5]]);
      const res = await get('/deload-check');
      expect(res.consecutiveWeeks).toBe(2);
      expect(res.reason).toBeUndefined();
      expect(volumes(res)).toEqual([500, 1000, 2000]);
    });

    it('the oldest week in the window is a whole week on any day, so the answer does not move Tuesday to Sunday', async () => {
      // Mon Apr 27 is big (20 sets), Sun May 3 is small (1 set): the Apr 27 week is 2100 kg.
      // A window that started on Tuesday Jun 23 minus 56 days (Apr 28) would drop the
      // big Monday and see only 100 kg, making May 4 (200 kg) look like a rise.
      seedWeeks([['2099-04-27', 20], ['2099-05-03', 1], ['2099-05-04', 2], ['2099-05-11', 1]]);
      seedWeeks([['2099-05-18', 1], ['2099-05-25', 3]]);
      freeze('2099-06-22T18:00:00Z');
      const monday = await get('/deload-check');
      freeze('2099-06-23T18:00:00Z');
      const tuesday = await get('/deload-check');
      freeze('2099-06-28T18:00:00Z');
      const sunday = await get('/deload-check');
      expect(tuesday).toEqual(monday);
      expect(sunday).toEqual(monday);
      expect(monday.weeklyVolumes[0]).toEqual({ week: '2099-04-27', volume: 2100 });
    });

    it('a week off just before the current week is not listed', async () => {
      seedWeeks([['2099-05-25', 10], ['2099-06-01', 20], ['2099-06-08', 30], ['2099-06-22', 40]]);
      freeze('2099-06-23T18:00:00Z'); // Jun 15 is a week off, Jun 22 is current
      const res = await get('/deload-check');
      expect(res.weeklyVolumes.map((w: { week: string }) => w.week)).toEqual(['2099-05-25', '2099-06-01', '2099-06-08']);
      expect(res.consecutiveWeeks).toBe(2);
    });
  });
});

describe('weekly buckets in reports', () => {
  it('GET /reports/frequency counts the New Year week once, Monday to Sunday', async () => {
    logWorkout('2099-12-21');
    logWorkout('2099-12-27'); // Sunday: same week as Dec 21
    logWorkout('2099-12-30');
    logWorkout('2100-01-02'); // Saturday: same Mon-Sun week as Dec 30
    logWorkout('2100-01-04'); // Monday: a new week
    freeze('2100-01-06T18:00:00Z');
    const { weeks } = await get('/reports/frequency');
    expect(weeks.map((w: { week: string; weekStart: string; count: number }) => [w.week, w.weekStart, w.count])).toEqual([
      ['2099-12-21', '2099-12-21', 2],
      ['2099-12-28', '2099-12-30', 2],
      ['2100-01-04', '2100-01-04', 1],
    ]);
  });

  it('GET /reports/summary: "this week" starts on Monday, also on a Sunday evening', async () => {
    logWorkout('2099-12-06'); // Sunday of the week before
    logWorkout('2099-12-07'); // Monday
    freeze('2099-12-09T18:00:00Z'); // Wednesday noon: last Sunday is not this week
    expect((await get('/reports/summary')).workoutsThisWeek).toBe(1);
    logWorkout('2099-12-13'); // Sunday
    freeze('2099-12-14T03:00:00Z'); // 9 pm CST on Sunday Dec 13
    expect((await get('/reports/summary')).workoutsThisWeek).toBe(2);
    freeze('2099-12-14T14:00:00Z'); // Monday morning
    expect((await get('/reports/summary')).workoutsThisWeek).toBe(0);
  });
});

describe('GET /challenges/current', () => {
  // 9 pm CST on Dec 31, 2099. In UTC it is already January 2100.
  const newYearsEve = '2100-01-01T03:00:00Z';

  it('needs four workouts in the last four weeks before it sets a challenge', async () => {
    for (const date of ['2099-12-10', '2099-12-17', '2099-12-24']) logWorkout(date);
    freeze(newYearsEve);
    const res = await get('/challenges/current');
    expect(res.challenge).toBeNull();
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM challenges').get()).toEqual({ n: 0 });
  });

  it("on the last evening of the month it is still that month's challenge", async () => {
    // 10 workouts in the last 28 days (Dec 4 - 31), 8 of them in December... all 10 here are.
    for (const day of ['05', '08', '10', '12', '15', '17', '19', '22', '26', '29']) logWorkout(`2099-12-${day}`);
    logWorkout('2099-11-20'); // older than 28 days: not in the average, not in December
    freeze(newYearsEve);
    const { challenge } = await get('/challenges/current');
    expect(challenge).toMatchObject({
      month: '2099-12',
      type: 'workouts', // December: 12 % 3 = 0
      targetValue: 11, // 10 workouts x 1.12, rounded
      unit: 'workouts',
      description: 'Complete 11 workouts in December',
      currentValue: 10,
    });
    expect(challenge.completed).toBeFalsy();
  });

  it('asking again reuses the stored challenge; reaching the target completes it once', async () => {
    for (const day of ['05', '08', '10', '12', '15', '17', '19', '22', '26', '29']) logWorkout(`2099-12-${day}`);
    freeze(newYearsEve);
    const first = (await get('/challenges/current')).challenge;
    logWorkout('2099-12-31');
    const second = (await get('/challenges/current')).challenge;
    expect(second.id).toBe(first.id);
    expect(second.targetValue).toBe(11); // the target does not move as workouts are added
    expect(second.currentValue).toBe(11);
    expect(second.completed).toBe(true);
    expect(second.completedAt).toBe('2100-01-01T03:00:00.000Z');

    freeze('2100-01-01T04:00:00Z');
    const third = (await get('/challenges/current')).challenge;
    expect(third.completedAt).toBe('2100-01-01T03:00:00.000Z'); // not re-stamped
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM challenges').get()).toEqual({ n: 1 });
  });

  it('volume progress is a whole number of lbs, and completes when that number reaches the target', async () => {
    // 1000 kg is 2,204.6 lbs. The card rounds, so it would read "2205 / 2205"
    // while still incomplete if the comparison used the unrounded value.
    sqlite
      .prepare("INSERT INTO challenges (month, type, description, target_value, unit) VALUES ('2100-02', 'volume', 'made up', 2205, 'lbs')")
      .run();
    logWorkout('2100-02-02', 10); // 10 x (10 reps x 10 kg)
    freeze('2100-02-24T18:00:00Z');
    const { challenge } = await get('/challenges/current');
    expect(challenge.currentValue).toBe(2205);
    expect(challenge.completed).toBe(true);
  });

  it('GET /challenges/history lists past challenges, oldest month first', async () => {
    expect((await get('/challenges/history')).challenges).toEqual([]);
    const insert = sqlite.prepare('INSERT INTO challenges (month, type, description, target_value, unit, completed) VALUES (?, ?, ?, ?, ?, ?)');
    insert.run('2099-11', 'sets', 'made up', 100, 'sets', 1);
    insert.run('2099-10', 'workouts', 'made up', 10, 'workouts', 0);
    const { challenges } = await get('/challenges/history');
    expect(challenges.map((c: { month: string; completed: boolean; targetValue: number }) => [c.month, c.completed, c.targetValue])).toEqual([
      ['2099-10', false, 10],
      ['2099-11', true, 100],
    ]);
  });

  it('a volume challenge sets its target in pounds, converted from kg in the database', async () => {
    // February: 2 % 3 = 2 -> volume. Four workouts of 10 x (10 reps x 10 kg) = 4000 kg.
    for (const day of ['02', '09', '16', '23']) logWorkout(`2100-02-${day}`, 10);
    freeze('2100-02-24T18:00:00Z');
    const { challenge } = await get('/challenges/current');
    expect(challenge.type).toBe('volume');
    expect(challenge.unit).toBe('lbs');
    const targetKg = Math.round(4000 * 1.12);
    expect(challenge.targetValue).toBe(Math.round(targetKg * 2.20462));
    expect(challenge.description).toBe(`Lift ${Math.round(targetKg * 2.20462).toLocaleString()} lbs in February`);
  });

  it('volume progress is reported in the same unit as the target (lbs), and completes at the target', async () => {
    for (const day of ['02', '09', '16', '23']) logWorkout(`2100-02-${day}`, 10);
    freeze('2100-02-24T18:00:00Z');
    const { challenge } = await get('/challenges/current');
    expect(challenge.unit).toBe('lbs');
    expect(challenge.currentValue).toBeCloseTo(4000 * 2.20462, 0); // 4000 kg lifted
    expect(challenge.completed).toBeFalsy(); // 8,818 of 9,877 lbs

    logWorkout('2100-02-24', 5); // 4500 kg = 9,921 lbs: past the target
    const done = (await get('/challenges/current')).challenge;
    expect(done.currentValue).toBeGreaterThanOrEqual(done.targetValue);
    expect(done.completed).toBe(true);
  });
});

describe('GET /achievements', () => {
  const unlocked = (res: { achievements: { key: string; unlockedAt: string | null }[] }) =>
    res.achievements.filter(a => a.unlockedAt).map(a => a.key);

  it('starts with everything locked and unlocks a milestone once, keeping the first date', async () => {
    freeze('2099-03-01T18:00:00Z');
    const empty = await get('/achievements');
    expect(empty.unlocked).toBe(0);
    expect(empty.total).toBe(empty.achievements.length);

    for (let i = 0; i < 10; i++) logWorkout(`2098-0${(i % 9) + 1}-1${i}`); // 10 workouts, months apart
    freeze('2099-03-02T18:00:00Z');
    const after = await get('/achievements');
    expect(unlocked(after)).toEqual(['workouts_10']);
    const at = after.achievements.find((a: { key: string }) => a.key === 'workouts_10').unlockedAt;
    expect(at).toBe('2099-03-02T18:00:00.000Z');

    freeze('2099-04-01T18:00:00Z');
    const later = await get('/achievements');
    expect(later.achievements.find((a: { key: string }) => a.key === 'workouts_10').unlockedAt).toBe(at);
    expect(later.unlocked).toBe(1);
  });

  it('volume milestones are in pounds and ignore warm-ups', async () => {
    // 45,000 kg of working volume = 99,208 lbs: just short of 100,000 lbs.
    const we = logWorkout('2099-03-01', 45, 10, 100);
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed) VALUES (?, 10, 100, 1, 1)').run(we);
    freeze('2099-03-02T18:00:00Z');
    expect(unlocked(await get('/achievements'))).not.toContain('volume_100k');
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, 10, 100, 1)').run(we); // 46,000 kg = 101,413 lbs
    expect(unlocked(await get('/achievements'))).toContain('volume_100k');
  });

  describe('streak milestones are counted in Mon-Sun weeks', () => {
    // Mondays in 2099: Nov 16, 23, 30, Dec 7, 14.
    it('four workouts in four days are one week, not a 4-week streak', async () => {
      for (const date of ['2099-12-08', '2099-12-09', '2099-12-10', '2099-12-11']) logWorkout(date);
      freeze('2099-12-11T18:00:00Z');
      expect(unlocked(await get('/achievements'))).not.toContain('streak_4');
    });

    it('one workout in each of four weeks in a row unlocks it, however far apart the days are', async () => {
      // Monday, Sunday, Wednesday, Friday: gaps of up to 9 days.
      for (const date of ['2099-11-16', '2099-11-29', '2099-12-02', '2099-12-11']) logWorkout(date);
      freeze('2099-12-11T18:00:00Z');
      const res = await get('/achievements');
      expect(unlocked(res)).toContain('streak_4');
      expect(unlocked(res)).not.toContain('streak_8');
    });

    it('three weeks are not four', async () => {
      for (const date of ['2099-11-25', '2099-12-02', '2099-12-09']) logWorkout(date);
      freeze('2099-12-11T18:00:00Z');
      expect(unlocked(await get('/achievements'))).not.toContain('streak_4');
    });

    it('a week with no workout breaks the streak', async () => {
      // Weeks of Nov 9 and Nov 16, nothing in the week of Nov 23, then Nov 30 and Dec 7.
      for (const date of ['2099-11-10', '2099-11-17', '2099-12-01', '2099-12-08']) logWorkout(date);
      freeze('2099-12-11T18:00:00Z');
      expect(unlocked(await get('/achievements'))).not.toContain('streak_4');
    });

    it('still stands on Monday morning before this week has a workout, and is gone a week later', async () => {
      for (const date of ['2099-11-16', '2099-11-23', '2099-11-30', '2099-12-07']) logWorkout(date);
      freeze('2099-12-14T14:00:00Z'); // 8 am CST, Monday Dec 14: nothing logged this week yet
      expect(unlocked(await get('/achievements'))).toContain('streak_4');

      sqlite.prepare('DELETE FROM achievements').run();
      freeze('2099-12-21T14:00:00Z'); // a full week with no workout has passed
      expect(unlocked(await get('/achievements'))).not.toContain('streak_4');
    });

    it('on Sunday evening the week is still the Central one', async () => {
      for (const date of ['2099-11-23', '2099-11-30', '2099-12-07', '2099-12-14']) logWorkout(date);
      // 9 pm CST on Sunday Dec 27 (UTC: Monday Dec 28). In Central time last
      // week is Dec 14-20, which has a workout, so the 4-week streak stands.
      // Read in UTC, "last week" would be the empty Dec 21-27 and it would be 0.
      freeze('2099-12-28T03:00:00Z');
      expect(unlocked(await get('/achievements'))).toContain('streak_4');
    });

    it('an unlocked milestone stays unlocked after the streak ends', async () => {
      for (const date of ['2099-11-16', '2099-11-23', '2099-11-30', '2099-12-07']) logWorkout(date);
      freeze('2099-12-11T18:00:00Z');
      expect(unlocked(await get('/achievements'))).toContain('streak_4');
      freeze('2100-03-01T18:00:00Z'); // months without training
      expect(unlocked(await get('/achievements'))).toContain('streak_4');
    });
  });
});

describe('active program pointer', () => {
  function seedProgram(name: string, dayNames: string[]) {
    const id = Number(sqlite.prepare('INSERT INTO programs (name) VALUES (?)').run(name).lastInsertRowid);
    dayNames.forEach((day, i) =>
      sqlite.prepare('INSERT INTO program_days (program_id, name, day_order) VALUES (?, ?, ?)').run(id, day, i),
    );
    return id;
  }
  const post = (url: string) => app.inject({ method: 'POST', url });

  it("activating stamps the Central date as the program's start", async () => {
    const id = seedProgram('Rollup PPL', ['Push', 'Pull', 'Legs']);
    freeze('2099-12-10T02:30:00Z'); // 8:30 pm CST on Dec 9
    const res = await post(`/programs/${id}/activate`);
    expect(res.statusCode).toBe(200);
    expect(res.json().active).toMatchObject({ programId: id, startDate: '2099-12-09', currentDayIndex: 0 });
  });

  it('advance walks the days in order and wraps to the first', async () => {
    const id = seedProgram('Rollup PPL', ['Push', 'Pull', 'Legs']);
    await post(`/programs/${id}/activate`);
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      const active = await get('/programs/active');
      seen.push(active.day.name);
      expect(active.totalDays).toBe(3);
      const adv = await post('/programs/active/advance');
      expect(adv.json()).toEqual({ dayIndex: (i + 1) % 3, totalDays: 3 });
    }
    expect(seen).toEqual(['Push', 'Pull', 'Legs', 'Push']);
  });

  it('activating another program replaces the first and starts at its day one', async () => {
    const a = seedProgram('Rollup A', ['A1', 'A2']);
    const b = seedProgram('Rollup B', ['B1', 'B2']);
    await post(`/programs/${a}/activate`);
    await post('/programs/active/advance');
    await post(`/programs/${b}/activate`);
    const active = await get('/programs/active');
    expect(active.program.name).toBe('Rollup B');
    expect(active.dayIndex).toBe(0);
    expect(active.day.name).toBe('B1');
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM active_program').get()).toEqual({ n: 1 });
  });

  it('unknown program, nothing active, and deactivate', async () => {
    expect((await post('/programs/999999/activate')).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/programs/active' })).statusCode).toBe(404);
    expect((await post('/programs/active/advance')).statusCode).toBe(404);

    const id = seedProgram('Rollup PPL', ['Push']);
    await post(`/programs/${id}/activate`);
    expect((await app.inject({ method: 'DELETE', url: '/programs/active' })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/programs/active' })).statusCode).toBe(404);
    // The program itself is kept.
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM programs').get()).toEqual({ n: 1 });
  });

  it('deleting the active program clears the pointer with it', async () => {
    const id = seedProgram('Rollup PPL', ['Push']);
    await post(`/programs/${id}/activate`);
    expect((await app.inject({ method: 'DELETE', url: `/programs/${id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/programs/active' })).statusCode).toBe(404);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM program_days').get()).toEqual({ n: 0 });
  });
});

describe('GET /reports/summary currentStreak', () => {
  // Rule: workout days in a row with at most 2 rest days between them; the
  // streak is alive while the last workout was at most 2 days ago.
  // Wednesday 2099-12-09, 12 pm CST; the Central date is 2099-12-09.
  const streak = async () => (await get('/reports/summary')).currentStreak;
  beforeEach(() => freeze('2099-12-09T18:00:00Z'));

  it('is 0 with no workouts', async () => {
    expect(await streak()).toBe(0);
  });

  it('is 1 with a workout today', async () => {
    logWorkout('2099-12-09');
    expect(await streak()).toBe(1);
  });

  it('is still 1 when the last workout was 2 days ago', async () => {
    logWorkout('2099-12-07');
    expect(await streak()).toBe(1);
  });

  it("uses the Central date for today: at 8:30 pm CST a workout 2 days ago is still alive", async () => {
    freeze('2099-12-10T02:30:00Z'); // UTC says Dec 10 (3 days after Dec 7); Central says Dec 9
    logWorkout('2099-12-07');
    expect(await streak()).toBe(1);
  });

  it('is 0 when the last workout was 3 days ago', async () => {
    logWorkout('2099-12-06');
    expect(await streak()).toBe(0);
  });

  it('keeps going across gaps of one rest day', async () => {
    for (const date of ['2099-12-09', '2099-12-07', '2099-12-05']) logWorkout(date);
    expect(await streak()).toBe(3);
  });

  it('keeps going across gaps of two rest days', async () => {
    for (const date of ['2099-12-09', '2099-12-06', '2099-12-03']) logWorkout(date);
    expect(await streak()).toBe(3);
  });

  it('breaks at three rest days: the older workout does not join', async () => {
    for (const date of ['2099-12-09', '2099-12-05']) logWorkout(date);
    expect(await streak()).toBe(1);
  });

  it('counts two workouts on the same date once', async () => {
    logWorkout('2099-12-09');
    logWorkout('2099-12-09');
    expect(await streak()).toBe(1);
  });

  it('does not count a day whose sets were never performed', async () => {
    const weId = logWorkout('2099-12-09');
    sqlite.prepare('UPDATE sets SET completed = 0 WHERE workout_exercise_id = ?').run(weId);
    expect(await streak()).toBe(0);
  });

  it('does not count a mobility-only day', async () => {
    const stretchId = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Rollup Test Hamstring Stretch')").run().lastInsertRowid);
    try {
      const workoutId = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run('2099-12-09').lastInsertRowid);
      const weId = Number(
        sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)').run(workoutId, stretchId).lastInsertRowid,
      );
      sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, 1, 0, 1)').run(weId);
      expect(await streak()).toBe(0);
    } finally {
      // The workout references the exercise (foreign key), so it goes first.
      sqlite.prepare('DELETE FROM workouts').run();
      sqlite.prepare('DELETE FROM exercises WHERE id = ?').run(stretchId);
    }
  });

  // Cardio-only days are training days: the streak filter excludes mobility only.
  // Runs `body` with a "Rollup Test Treadmill" exercise and a helper that logs one
  // cardio set on a date, then removes the workouts and the exercise.
  async function withTreadmill(body: (logCardio: (date: string, completed: 0 | 1) => void) => Promise<void>) {
    const treadmillId = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Rollup Test Treadmill')").run().lastInsertRowid);
    const logCardio = (date: string, completed: 0 | 1) => {
      const workoutId = Number(sqlite.prepare('INSERT INTO workouts (date) VALUES (?)').run(date).lastInsertRowid);
      const weId = Number(
        sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)').run(workoutId, treadmillId).lastInsertRowid,
      );
      sqlite.prepare('INSERT INTO sets (workout_exercise_id, duration_seconds, completed) VALUES (?, 1200, ?)').run(weId, completed);
    };
    try {
      await body(logCardio);
    } finally {
      // The workouts reference the exercise (foreign key), so they go first.
      sqlite.prepare('DELETE FROM workouts').run();
      sqlite.prepare('DELETE FROM exercises WHERE id = ?').run(treadmillId);
    }
  }

  it('counts a cardio-only day', async () => {
    await withTreadmill(async (logCardio) => {
      logCardio('2099-12-09', 1);
      expect(await streak()).toBe(1);
    });
  });

  it('keeps a lift from 2 days ago and a cardio-only day today in one streak', async () => {
    await withTreadmill(async (logCardio) => {
      logWorkout('2099-12-07');
      logCardio('2099-12-09', 1);
      expect(await streak()).toBe(2);
    });
  });

  it('does not count a cardio day whose set was never performed', async () => {
    await withTreadmill(async (logCardio) => {
      logCardio('2099-12-09', 0);
      expect(await streak()).toBe(0);
    });
  });
});
