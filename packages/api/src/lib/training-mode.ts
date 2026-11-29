// Which training mode applies today (#132).
//
// 'leanout' (lose fat, keep muscle) is a goal mode with an optional start
// date, so it can be set ahead of time and switch itself on. It does not run
// while a return-to-training (re-entry) plan is active: re-entry wins. The
// dated cut window is the legacy mode and applies only when lean-out does not.

import { sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { computeReentry, type ReentryStatus, type TrainingModeStatus } from 'fitlocal-shared';
import type * as schemaTypes from '../schema/index.js';
import { strengthWorkoutDates } from '../routes/reentry.js';

type DB = BetterSQLite3Database<typeof schemaTypes>;

export interface GoalModeRow {
  goal_mode: string | null;
  goal_mode_start_date: string | null;
  cut_start_date: string | null;
  cut_end_date: string | null;
}

/** Pure rule, for tests. `today` is the user's calendar date (America/Chicago). */
export function resolveTrainingMode(
  goals: GoalModeRow | null,
  today: string,
  reentry: Pick<ReentryStatus, 'week' | 'totalWeeks'> | null,
): TrainingModeStatus {
  const inCut = !!goals?.cut_start_date && !!goals?.cut_end_date
    && today >= goals.cut_start_date && today <= goals.cut_end_date;
  const fallback = inCut ? 'cut' : 'normal';

  if (goals?.goal_mode !== 'leanout') return { mode: fallback, pending: null };

  const start = goals.goal_mode_start_date;
  if (start && today < start) {
    return { mode: fallback, pending: { reason: 'starts_later', startDate: start } };
  }
  if (reentry) {
    // Re-entry wins. A cut on top of re-entry would take another jump off
    // weights that re-entry has already lowered, so the cut dates are not used here.
    return { mode: 'normal', pending: { reason: 'reentry', week: reentry.week, totalWeeks: reentry.totalWeeks } };
  }
  return { mode: 'leanout', pending: null };
}

export function getTrainingMode(db: DB, today: string): TrainingModeStatus {
  const rows = db.all<GoalModeRow>(
    sql`SELECT goal_mode, goal_mode_start_date, cut_start_date, cut_end_date FROM user_goals LIMIT 1`
  );
  const goals = rows[0] ?? null;
  // Only look up re-entry when it can change the answer.
  const reentry = goals?.goal_mode === 'leanout' ? computeReentry(strengthWorkoutDates(db), today) : null;
  return resolveTrainingMode(goals, today, reentry);
}
