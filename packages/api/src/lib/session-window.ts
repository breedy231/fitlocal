import { eq } from 'drizzle-orm';
import { db, schema } from '../db.js';

// Date helpers live in ./dates.ts (DB-free); re-exported for existing imports.
import { localDate } from './dates.js';
export { localDate, addDays, mondayOf, daysBetween } from './dates.js';

// started_at marks the real start of a *live* session so HR samples can be
// bucketed into its [started_at, ended_at] window (#59). Only stamp it when the
// workout's date is today in the user's tz — a back-logged workout (date in the
// past) would otherwise get a wrong-day window that silently swallows nothing
// and blocks HR matching forever. Back-logged → null (no false window).
export function startedAtForNewWorkout(date: string, now: Date = new Date()): string | null {
  return date === localDate(now) ? now.toISOString() : null;
}

// How long after its last activity a workout still counts as in progress.
export const LIVE_GAP_MS = 3 * 60 * 60_000;

export interface WorkoutWindowRow {
  date: string;
  startedAt: string | null;
  endedAt: string | null;
}

// May this workout's ended_at move to `at`? Only while the workout is live:
//  - it has a started_at (back-logged workouts stay windowless),
//  - its date is `at`'s calendar date in the user's timezone, and
//  - `at` is no earlier than, and within LIVE_GAP_MS of, its last activity
//    (ended_at, else started_at).
// Without this, a set edit or a page-hidden stamp on an old workout set
// ended_at = now, stretching its HR window across days; the next /hr-samples
// post then replaced its real samples with whatever the Watch recorded since.
export function canExtendWindow(w: WorkoutWindowRow, at: Date): boolean {
  if (!w.startedAt) return false;
  const atMs = at.getTime();
  const startMs = Date.parse(w.startedAt);
  if (!Number.isFinite(atMs) || !Number.isFinite(startMs)) return false;
  if (w.date !== localDate(at)) return false;
  const endMs = w.endedAt ? Date.parse(w.endedAt) : NaN;
  const lastActivity = Number.isFinite(endMs) ? Math.max(startMs, endMs) : startMs;
  return atMs >= lastActivity && atMs - lastActivity <= LIVE_GAP_MS;
}

function windowRow(workoutId: number): WorkoutWindowRow | undefined {
  return db
    .select({ date: schema.workouts.date, startedAt: schema.workouts.startedAt, endedAt: schema.workouts.endedAt })
    .from(schema.workouts)
    .where(eq(schema.workouts.id, workoutId))
    .get();
}

// Server-side heartbeat: every logged set extends the workout's HR window to the
// last real activity. This replaces the flaky client-side markEnded() PATCH,
// which rode a fetch(keepalive) that iOS PWAs drop on background/swipe-kill —
// the reason ended_at was never persisting in practice. Only a workout that is
// live right now (canExtendWindow) is extended.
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
  const w = windowRow(workoutId);
  if (!w || !canExtendWindow(w, now)) return;
  db.update(schema.workouts)
    .set({ endedAt: now.toISOString() })
    .where(eq(schema.workouts.id, workoutId))
    .run();
}

// A workout PUT/PATCH body with `endedAt` on its own is a client stamp (the log
// page sends one when it is hidden and one on Finish). It is kept only if the
// workout is live at that time; otherwise the key is dropped and the rest of
// the body applies. `endedAt` sent together with `startedAt` is an explicit
// window edit and passes through, as does `endedAt: null`.
export function dropStaleEndedAt<T extends { startedAt?: unknown; endedAt?: unknown }>(workoutId: number, body: T): T {
  if (typeof body.endedAt !== 'string' || 'startedAt' in body) return body;
  const w = windowRow(workoutId);
  if (!w || canExtendWindow(w, new Date(body.endedAt))) return body;
  const rest = { ...body };
  delete rest.endedAt;
  return rest;
}
