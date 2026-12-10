// Runs this week, for goal 'cut' (spec 28): how many days since Monday had a
// run, so the generator knows whether to put another one in the workout.

import { sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { HIGH_IMPACT_CARDIO_PATTERN } from 'fitlocal-shared';
import type * as schemaTypes from '../schema/index.js';
import { mondayOf } from './dates.js';
import { PERFORMED_SET } from './performed-sets.js';

type DB = BetterSQLite3Database<typeof schemaTypes>;

/**
 * Distinct days from Monday of `today`'s week (Mon-Sun, America/Chicago dates)
 * through `today` with at least one performed (ticked) set of a running
 * exercise ("Running", "Running - Treadmill", jogging, sprinting). Today's run
 * counts. One query; names are matched in JS with the shared pattern.
 */
export function countRunsThisWeek(db: DB, today: string): number {
  const rows = db.all<{ date: string; name: string }>(sql`
    SELECT DISTINCT w.date AS date, e.name AS name
      FROM sets s
      JOIN workout_exercises we ON we.id = s.workout_exercise_id
      JOIN workouts w ON w.id = we.workout_id
      JOIN exercises e ON e.id = we.exercise_id
     WHERE w.date >= ${mondayOf(today)} AND w.date <= ${today}
       AND ${PERFORMED_SET()}
  `);
  return new Set(rows.filter(r => HIGH_IMPACT_CARDIO_PATTERN.test(r.name)).map(r => r.date)).size;
}
