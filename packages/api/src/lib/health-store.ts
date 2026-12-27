// The one place that writes a day of health data (spec 93).
//
// health_snapshots has one row per date. Callers decide what a reading means
// (unit conversion, body-fat clean-up, date checks); this function only files
// what is left. Rule: null, missing or zero means "not sent", so it never
// overwrites a stored value, and no other column is touched.
import { eq } from 'drizzle-orm';
import type { db } from '../db.js';
import * as schema from '../schema/index.js';

// The db import is type-only and the schema comes from its own module, so this
// module does not open the database at import time.
// `tx` is the db itself or the transaction handed out by `db.transaction`.
type Db = typeof db;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type HealthStore = Db | Tx;

export type HealthDay = {
  restingHr?: number | null;
  hrv?: number | null;
  sleepHours?: number | null;
  steps?: number | null;
  bodyWeightKg?: number | null;
  calories?: number | null;
  proteinG?: number | null;
  bodyFatPct?: number | null;
  leanMassKg?: number | null;
  waistCm?: number | null;
};

const HEALTH_DAY_KEYS = [
  'restingHr', 'hrv', 'sleepHours', 'steps', 'bodyWeightKg',
  'calories', 'proteinG', 'bodyFatPct', 'leanMassKg', 'waistCm',
] as const satisfies readonly (keyof HealthDay)[];

/**
 * Write one day. Inserts the row when the date is new (even with nothing to
 * store: a bare row), otherwise updates only the columns that were sent.
 * An existing day with nothing to store is not written and answers 'updated'.
 */
export function saveHealthDay(tx: HealthStore, date: string, values: HealthDay): 'inserted' | 'updated' {
  const fields: Partial<Record<(typeof HEALTH_DAY_KEYS)[number], number>> = {};
  for (const key of HEALTH_DAY_KEYS) {
    const value = values[key];
    if (value) fields[key] = value;
  }

  const existing = tx
    .select({ id: schema.healthSnapshots.id })
    .from(schema.healthSnapshots)
    .where(eq(schema.healthSnapshots.date, date))
    .get();
  if (existing) {
    if (Object.keys(fields).length > 0) {
      tx.update(schema.healthSnapshots).set(fields).where(eq(schema.healthSnapshots.id, existing.id)).run();
    }
    return 'updated';
  }
  tx.insert(schema.healthSnapshots).values({ date, ...fields }).run();
  return 'inserted';
}
