import { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import {
  CARDIO_PATTERN,
  MOBILITY_PATTERN,
  LIFT_BASELINE_DAYS,
  computeLeanoutStatus,
  type LeanoutStatus,
} from 'fitlocal-shared';
import { db } from '../db.js';
import { epley1RMSql } from '../lib/strength.js';
import { localDate } from '../lib/session-window.js';
import { getTrainingMode } from '../lib/training-mode.js';
import { countRunsThisWeek } from '../lib/runs.js';
import { PERFORMED_SET } from '../lib/performed-sets.js';

const E1RM_SQL = sql.raw(epley1RMSql('s.weight_kg', 's.reps'));

function daysBefore(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/** Lean-out progress (#132): weight pace, waist / body-fat trend, main-lift retention. */
export function getLeanoutStatus(today: string = localDate()): LeanoutStatus {
  const measures = db.all<{ date: string; body_weight_kg: number | null; waist_cm: number | null; body_fat_pct: number | null; calories: number | null }>(sql`
    SELECT date, body_weight_kg, waist_cm, body_fat_pct, calories
      FROM health_snapshots
     WHERE date >= ${daysBefore(today, 180)} AND date <= ${today}
     ORDER BY date
  `);
  const weightSince = daysBefore(today, 30);
  const weights = measures
    .filter(m => m.body_weight_kg != null && m.date >= weightSince)
    .map(m => ({ date: m.date, value: m.body_weight_kg! }));
  const waists = measures.filter(m => m.waist_cm != null).map(m => ({ date: m.date, value: m.waist_cm! }));
  const bodyFats = measures.filter(m => m.body_fat_pct != null).map(m => ({ date: m.date, value: m.body_fat_pct! }));

  // The same rows feed the maintenance estimate (it filters its own 28-day window).
  const intakeDays = measures.map(m => ({ date: m.date, calories: m.calories, bodyWeightKg: m.body_weight_kg }));

  // Assisted (negative) sets are left out on purpose: see Specs/59.
  const rows = db.all<{ exercise_id: number; name: string; date: string; e1rm: number | null }>(sql`
    SELECT we.exercise_id, e.name, w.date, MAX(${E1RM_SQL}) AS e1rm
      FROM sets s
      JOIN workout_exercises we ON we.id = s.workout_exercise_id
      JOIN workouts w ON w.id = we.workout_id
      JOIN exercises e ON e.id = we.exercise_id
     WHERE s.is_warmup = 0 AND s.weight_kg > 0 AND s.reps > 0
       AND ${PERFORMED_SET()}
       AND w.date > ${daysBefore(today, LIFT_BASELINE_DAYS)} AND w.date <= ${today}
     GROUP BY we.exercise_id, w.date
  `);
  // Cardio and mobility are classified in JS with the shared patterns (CLAUDE.md).
  const liftSessions = rows
    .filter(r => r.e1rm != null && !CARDIO_PATTERN.test(r.name) && !MOBILITY_PATTERN.test(r.name))
    .map(r => ({ exerciseId: r.exercise_id, name: r.name, date: r.date, e1rmKg: r.e1rm! }));

  const mode = getTrainingMode(db, today);
  return computeLeanoutStatus({
    today,
    mode,
    weights,
    waists,
    bodyFats,
    liftSessions,
    intakeDays,
    // Only while a cut is on: the card hides the run line for a pending cut.
    runsThisWeek: mode.goal === 'cut' && mode.mode === 'leanout' ? countRunsThisWeek(db, today) : null,
  });
}

export async function leanoutRoutes(app: FastifyInstance) {
  app.get('/leanout-status', async (): Promise<LeanoutStatus> => getLeanoutStatus());
}
