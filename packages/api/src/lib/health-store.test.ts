// saveHealthDay against a temp DB whose schema comes from migrate.ts.
// Every number is made up, on dates in 2099.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-health-store-${randomUUID()}.db`);
let sqlite: import('better-sqlite3').Database;
let db: typeof import('../db.js').db;
let saveHealthDay: typeof import('./health-store.js').saveHealthDay;

const DAY = '2099-05-06';
const FULL = {
  restingHr: 51, hrv: 61, sleepHours: 7.5, steps: 8000, bodyWeightKg: 90.5,
  calories: 2500, proteinG: 180, bodyFatPct: 15.5, leanMassKg: 70.5, waistCm: 80.5,
};
const COLUMNS: Record<string, string> = {
  restingHr: 'resting_hr', hrv: 'hrv', sleepHours: 'sleep_hours', steps: 'steps', bodyWeightKg: 'body_weight_kg',
  calories: 'calories', proteinG: 'protein_g', bodyFatPct: 'body_fat_pct', leanMassKg: 'lean_mass_kg', waistCm: 'waist_cm',
};

function rows(date = DAY) {
  return sqlite.prepare('SELECT * FROM health_snapshots WHERE date = ?').all(date) as Record<string, number | null>[];
}
function asColumns(values: Record<string, number | null>) {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [COLUMNS[k], v]));
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  ({ db, sqlite } = await import('../db.js'));
  ({ saveHealthDay } = await import('./health-store.js'));
});

beforeEach(() => {
  sqlite.prepare('DELETE FROM health_snapshots').run();
});

afterAll(() => {
  sqlite?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('saveHealthDay', () => {
  it('inserts a new date with every value', () => {
    expect(saveHealthDay(db, DAY, FULL)).toBe('inserted');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject(asColumns(FULL));
  });

  it('updates the sent columns and keeps the other nine', () => {
    saveHealthDay(db, DAY, FULL);
    for (const key of Object.keys(FULL) as (keyof typeof FULL)[]) {
      const before = rows()[0];
      expect(saveHealthDay(db, DAY, { [key]: FULL[key] + 1 })).toBe('updated');
      const after = rows()[0];
      expect(rows()).toHaveLength(1);
      for (const [k, column] of Object.entries(COLUMNS)) {
        expect(after[column]).toBe(k === key ? FULL[key] + 1 : before[column]);
      }
    }
  });

  it('does not let zero or null overwrite a stored value', () => {
    saveHealthDay(db, DAY, FULL);
    const zeros = Object.fromEntries(Object.keys(FULL).map((k) => [k, 0]));
    const nulls = Object.fromEntries(Object.keys(FULL).map((k) => [k, null]));
    expect(saveHealthDay(db, DAY, zeros)).toBe('updated');
    expect(saveHealthDay(db, DAY, nulls)).toBe('updated');
    expect(rows()[0]).toMatchObject(asColumns(FULL));
  });

  it('stores nothing for zero and null on a new date, but still makes the row', () => {
    expect(saveHealthDay(db, DAY, { steps: 0, hrv: null, calories: undefined })).toBe('inserted');
    const [row] = rows();
    expect(row).toBeDefined();
    for (const column of Object.values(COLUMNS)) expect(row[column]).toBeNull();
  });

  it('inserts a bare row for an empty day and leaves an existing row alone', () => {
    expect(saveHealthDay(db, DAY, {})).toBe('inserted');
    expect(rows()).toHaveLength(1);
    saveHealthDay(db, DAY, FULL);
    expect(saveHealthDay(db, DAY, {})).toBe('updated');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject(asColumns(FULL));
  });

  it('keeps days apart', () => {
    saveHealthDay(db, DAY, { steps: 1000 });
    saveHealthDay(db, '2099-05-07', { steps: 2000 });
    expect(rows(DAY)[0].steps).toBe(1000);
    expect(rows('2099-05-07')[0].steps).toBe(2000);
  });

  it('works inside a transaction and commits with it', () => {
    const out = db.transaction((tx) => [saveHealthDay(tx, DAY, { steps: 1000 }), saveHealthDay(tx, DAY, { hrv: 40 })]);
    expect(out).toEqual(['inserted', 'updated']);
    expect(rows()[0]).toMatchObject({ steps: 1000, hrv: 40 });
  });

  it('rolls back with its transaction', () => {
    saveHealthDay(db, DAY, { steps: 1000 });
    expect(() =>
      db.transaction((tx) => {
        saveHealthDay(tx, DAY, { steps: 2000 });
        saveHealthDay(tx, '2099-05-07', { steps: 3000 });
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(rows()[0].steps).toBe(1000);
    expect(rows('2099-05-07')).toHaveLength(0);
  });
});
