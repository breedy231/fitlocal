// The two one-shot data migrations added in Dec 2026, run against a database
// in the state production is in before they deploy: every table present, no
// unique index on health_snapshots.date, neither migration key recorded.
//   - health_snapshots_unique_date_v1: merge duplicate days, then add the index.
//   - volume_challenge_recompute_v1: complete past volume challenges whose lbs
//     target was really met (progress used to be compared in kg).
// migrate.ts runs on import, so each run is a fresh import of the module.
// All data is made up.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-migrate-dec9-${randomUUID()}.db`);
const KEYS = ['health_snapshots_unique_date_v1', 'volume_challenge_recompute_v1'];

async function runMigrations() {
  vi.resetModules();
  process.env.DATABASE_PATH = TMP_DB;
  await import('./migrate.js');
}

// Open the DB, hand it to `fn`, close it (migrate.ts opens its own connection).
function withDb<T>(fn: (db: Database.Database) => T): T {
  const db = new Database(TMP_DB);
  try { return fn(db); } finally { db.close(); }
}

// Put the DB back into the pre-deploy state.
function rewind() {
  withDb((db) => {
    db.exec('DROP INDEX IF EXISTS idx_health_snapshots_date');
    for (const key of KEYS) db.prepare('DELETE FROM migrations WHERE key = ?').run(key);
    for (const table of ['health_snapshots', 'challenges', 'workouts', 'exercises']) db.exec(`DELETE FROM ${table}`);
  });
}

const hasIndex = () =>
  withDb((db) => db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'index' AND name = 'idx_health_snapshots_date'").get()) !== undefined;
const appliedKeys = () =>
  withDb((db) => (db.prepare(`SELECT key FROM migrations WHERE key IN (${KEYS.map(() => '?').join(',')}) ORDER BY key`).all(...KEYS) as { key: string }[]).map(r => r.key));

beforeAll(async () => {
  await runMigrations(); // an empty, fresh database
});

afterEach(() => vi.useRealTimers());

afterAll(() => {
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('on a fresh empty database', () => {
  it('both migrations run, and the unique index exists', () => {
    expect(appliedKeys()).toEqual(KEYS);
    expect(hasIndex()).toBe(true);
  });

  it('a second boot changes nothing and does not fail', async () => {
    await runMigrations();
    expect(appliedKeys()).toEqual(KEYS);
    expect(hasIndex()).toBe(true);
  });
});

describe('health_snapshots_unique_date_v1', () => {
  interface Row { id: number; date: string; steps: number | null; calories: number | null; body_weight_kg: number | null; hrv: number | null; waist_cm: number | null }
  const rows = () => withDb((db) => db.prepare('SELECT id, date, steps, calories, body_weight_kg, hrv, waist_cm FROM health_snapshots ORDER BY date, id').all() as Row[]);

  it('merges duplicate days into the oldest row, newest non-null value winning, then adds the index', async () => {
    rewind();
    const ids = withDb((db) => {
      const insert = db.prepare('INSERT INTO health_snapshots (date, steps, calories, body_weight_kg, hrv, waist_cm) VALUES (?, ?, ?, ?, ?, ?)');
      const id = (...args: unknown[]) => Number(insert.run(...args).lastInsertRowid);
      return {
        single: id('2099-01-01', 1000, 3000, 100, null, null),
        // Three rows for one day: each column takes its newest non-null value.
        first: id('2099-01-02', 1000, null, 100, 100, null),
        second: id('2099-01-02', 2000, 3000, null, null, null),
        third: id('2099-01-02', null, 4000, null, null, 200),
        // Two rows, the newer one empty: nothing is lost.
        kept: id('2099-01-03', 5000, 5000, 300, 300, 300),
        empty: id('2099-01-03', null, null, null, null, null),
      };
    });
    expect(hasIndex()).toBe(false);

    await runMigrations();

    expect(rows()).toEqual([
      { id: ids.single, date: '2099-01-01', steps: 1000, calories: 3000, body_weight_kg: 100, hrv: null, waist_cm: null },
      { id: ids.first, date: '2099-01-02', steps: 2000, calories: 4000, body_weight_kg: 100, hrv: 100, waist_cm: 200 },
      { id: ids.kept, date: '2099-01-03', steps: 5000, calories: 5000, body_weight_kg: 300, hrv: 300, waist_cm: 300 },
    ]);
    expect(hasIndex()).toBe(true);
    expect(appliedKeys()).toContain('health_snapshots_unique_date_v1');
  });

  it('after it, the database itself refuses a second row for a day', () => {
    withDb((db) => {
      db.prepare("INSERT INTO health_snapshots (date, steps) VALUES ('2099-02-01', 1000)").run();
      expect(() => db.prepare("INSERT INTO health_snapshots (date, steps) VALUES ('2099-02-01', 2000)").run()).toThrow(/UNIQUE/);
    });
  });

  it('with no duplicates it only adds the index and touches no row', async () => {
    rewind();
    withDb((db) => {
      db.prepare("INSERT INTO health_snapshots (date, steps) VALUES ('2099-03-01', 1000), ('2099-03-02', 2000)").run();
    });
    await runMigrations();
    expect(rows().map(r => [r.date, r.steps])).toEqual([['2099-03-01', 1000], ['2099-03-02', 2000]]);
    expect(hasIndex()).toBe(true);
  });
});

describe('volume_challenge_recompute_v1', () => {
  interface Challenge { month: string; type: string; completed: number | null; completed_at: string | null }
  const challenges = () =>
    withDb((db) => db.prepare('SELECT month, type, completed, completed_at FROM challenges ORDER BY month, id').all() as Challenge[]);

  // One workout on `date` lifting `kg` in total (10 reps at kg / 10).
  function seed(fn: (log: (date: string, kg: number, warmup?: boolean) => void, challenge: (month: string, type: string, target: number, done?: string) => void) => void) {
    withDb((db) => {
      const exId = Number(db.prepare("INSERT INTO exercises (name) VALUES ('Migration Test Press')").run().lastInsertRowid);
      fn(
        (date, kg, warmup = false) => {
          const w = Number(db.prepare('INSERT INTO workouts (date) VALUES (?)').run(date).lastInsertRowid);
          const we = Number(db.prepare('INSERT INTO workout_exercises (workout_id, exercise_id) VALUES (?, ?)').run(w, exId).lastInsertRowid);
          db.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, completed) VALUES (?, 10, ?, ?, 1)').run(we, kg / 10, warmup ? 1 : 0);
        },
        (month, type, target, done) => {
          db.prepare('INSERT INTO challenges (month, type, description, target_value, unit, completed, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(month, type, 'made up', target, type === 'volume' ? 'lbs' : type, done ? 1 : 0, done ?? null);
        },
      );
    });
  }

  it('completes past volume months that met their lbs target, dated the day the target was passed', async () => {
    rewind();
    seed((log, challenge) => {
      // Feb 2099: target 10,000 lbs. 3000 + 1000 + 1000 kg = 11,023 lbs. Passed on Feb 20 (8,818 -> 11,023).
      challenge('2099-02', 'volume', 10000);
      log('2099-02-03', 3000);
      log('2099-02-10', 1000);
      log('2099-02-20', 1000);
      log('2099-02-27', 500);
      // May 2099: target 10,000 lbs, 4000 kg = 8,818 lbs: not met. (4000 > nothing in kg terms either.)
      challenge('2099-05', 'volume', 10000);
      log('2099-05-05', 4000);
      log('2099-05-06', 9000, true); // warm-up volume does not count
      // Aug 2099: already completed under the old rule: left exactly as it is.
      challenge('2099-08', 'volume', 1000, '2099-08-15T01:02:03.000Z');
      log('2099-08-04', 5000);
      // A workouts challenge is not this migration's business.
      challenge('2099-10', 'workouts', 1);
      log('2099-10-02', 9000);
      // Nov 2099 is the current month below: the route completes it, not the migration.
      challenge('2099-11', 'volume', 1000);
      log('2099-11-03', 9000);
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2099-11-20T18:00:00Z'));

    await runMigrations();

    expect(challenges()).toEqual([
      { month: '2099-02', type: 'volume', completed: 1, completed_at: '2099-02-20T12:00:00.000Z' },
      { month: '2099-05', type: 'volume', completed: 0, completed_at: null },
      { month: '2099-08', type: 'volume', completed: 1, completed_at: '2099-08-15T01:02:03.000Z' },
      { month: '2099-10', type: 'workouts', completed: 0, completed_at: null },
      { month: '2099-11', type: 'volume', completed: 0, completed_at: null },
    ]);
    expect(appliedKeys()).toContain('volume_challenge_recompute_v1');
  });

  it('rounds to whole lbs the way the card does: 1000 kg (2,204.6 lbs) meets a 2,205 lbs target', async () => {
    rewind();
    seed((log, challenge) => {
      challenge('2099-02', 'volume', 2205);
      log('2099-02-03', 1000);
      challenge('2099-05', 'volume', 2206);
      log('2099-05-03', 1000);
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2099-11-20T18:00:00Z'));
    await runMigrations();
    expect(challenges().map(c => [c.month, c.completed])).toEqual([['2099-02', 1], ['2099-05', 0]]);
  });

  it('runs once: a later boot does not complete anything else', async () => {
    rewind();
    await runMigrations(); // nothing to do yet; the key is recorded
    seed((log, challenge) => {
      challenge('2099-08', 'volume', 1000);
      log('2099-08-04', 5000);
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2099-11-20T18:00:00Z'));
    await runMigrations();
    expect(challenges().find(c => c.month === '2099-08')!.completed).toBe(0);
  });
});
