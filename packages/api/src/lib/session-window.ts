import { eq } from 'drizzle-orm';
import { db, schema } from '../db.js';

// Date helpers live in ./dates.ts (DB-free); re-exported for existing imports.
import { localDate } from './dates.js';
export { localDate, addDays, mondayOf, mondayOfSql, daysBetween } from './dates.js';

// started_at marks the real start of a *live* session so HR samples can be
// bucketed into its [started_at, ended_at] window (#59). Only stamp it when the
// workout's date is today in the user's tz — a back-logged workout (date in the
// past) would otherwise get a wrong-day window that silently swallows nothing
// and blocks HR matching forever. Back-logged → null (no false window).
export function startedAtForNewWorkout(date: string, now: Date = new Date()): string | null {
  return date === localDate(now) ? now.toISOString() : null;
}

// Server-side heartbeat: every logged set extends the workout's HR window to the
// last real activity. This replaces the flaky client-side markEnded() PATCH,
// which rode a fetch(keepalive) that iOS PWAs drop on background/swipe-kill —
// the reason ended_at was never persisting in practice. Only workouts that have
// a started_at (i.e. live ones) get a window; back-logged workouts stay
// windowless so they can't false-match HR.
export function touchWorkoutEnd(workoutExerciseId: number, now: Date = new Date()): void {
  const we = db
    .select({ workoutId: schema.workoutExercises.workoutId })
    .from(schema.workoutExercises)
    .where(eq(schema.workoutExercises.id, workoutExerciseId))
    .get();
  if (!we) return;
  bumpWorkoutEndById(we.workoutId, now);
}

export function bumpWorkoutEndById(workoutId: number, now: Date = new Date()): void {
  const w = db
    .select({ startedAt: schema.workouts.startedAt })
    .from(schema.workouts)
    .where(eq(schema.workouts.id, workoutId))
    .get();
  if (!w || !w.startedAt) return; // no live window to extend
  db.update(schema.workouts)
    .set({ endedAt: now.toISOString() })
    .where(eq(schema.workouts.id, workoutId))
    .run();
}
