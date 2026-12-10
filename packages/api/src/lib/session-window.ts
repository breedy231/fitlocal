import { and, eq, isNull, or } from 'drizzle-orm';
import { MOBILITY_PATTERN } from 'fitlocal-shared';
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

// How long a workout may sit idle and still be picked up again without any
// sign that work remains (see canMoveEnd).
export const LIVE_GAP_MS = 3 * 60 * 60_000;

export interface WorkoutWindowRow {
  date: string;
  startedAt: string | null;
  endedAt: string | null;
}

// What is asking to move ended_at:
//  - 'heartbeat': a set was written (server clock).
//  - 'stamp': the log page was hidden (PATCH /workouts/:id {endedAt}).
//  - 'finish': the user tapped Finish (a workout PUT/PATCH with notes + endedAt).
export type EndMove = 'heartbeat' | 'stamp' | 'finish';

// May this workout's ended_at move to `at`?
//
// The bug this guards against: a set edit or a page-hidden stamp on an old
// workout set ended_at = now, stretching its HR window across days; the next
// /hr-samples post then replaced its real samples with resting HR. The guard
// must not do the opposite either and freeze a workout that is still going:
// the deploy guard (scripts/check-active-workout.sh), HR bucketing and Watch
// session matching all read ended_at as "last seen".
//
// Rules, in order:
//  1. A workout with no started_at has no window (back-logged), and the end
//     never moves before the start.
//  2. Day: `at` is on the workout's date (America/Chicago), or the workout is
//     running past midnight: it started on its date and `at` is within
//     LIVE_GAP_MS after its last activity.
//  3. Finish is explicit: once 1 and 2 hold it is taken as sent, and may move
//     the end time back (sets replayed from the offline queue bump ended_at to
//     the sync time; the Finish stamp carries the real time).
//  4. A heartbeat or stamp only ever extends. With no ended_at yet, the first
//     one opens the window however long after the start. After a gap longer
//     than LIVE_GAP_MS it counts only if the workout still has (or had, until
//     this write) unticked non-stretch sets; a finished workout re-opened
//     hours later the same day stays closed.
export function canMoveEnd(w: WorkoutWindowRow, at: Date, kind: EndMove, hasOpenSets: () => boolean): boolean {
  if (!w.startedAt) return false;
  const atMs = at.getTime();
  const startMs = Date.parse(w.startedAt);
  if (!Number.isFinite(atMs) || !Number.isFinite(startMs) || atMs < startMs) return false;
  const endMs = w.endedAt ? Date.parse(w.endedAt) : NaN;
  const hasEnd = Number.isFinite(endMs);
  const lastActivity = hasEnd ? Math.max(startMs, endMs) : startMs;

  const sameDay = w.date === localDate(at);
  const pastMidnight = !sameDay
    && w.date === localDate(new Date(startMs))
    && atMs >= lastActivity && atMs - lastActivity <= LIVE_GAP_MS;
  if (!sameDay && !pastMidnight) return false;

  if (kind === 'finish') return true;
  if (atMs < lastActivity) return false;
  if (!hasEnd) return true;
  if (atMs - lastActivity <= LIVE_GAP_MS) return true;
  return hasOpenSets();
}

function windowRow(workoutId: number): WorkoutWindowRow | undefined {
  return db
    .select({ date: schema.workouts.date, startedAt: schema.workouts.startedAt, endedAt: schema.workouts.endedAt })
    .from(schema.workouts)
    .where(eq(schema.workouts.id, workoutId))
    .get();
}

// Does the workout still have an unticked set on a non-stretch exercise? The
// same notion of "in progress" as the deploy guard: Finish leaves unticked
// stretch sets in place on purpose.
function hasOpenSets(workoutId: number): boolean {
  const rows = db
    .select({ name: schema.exercises.name })
    .from(schema.sets)
    .innerJoin(schema.workoutExercises, eq(schema.sets.workoutExerciseId, schema.workoutExercises.id))
    .innerJoin(schema.exercises, eq(schema.workoutExercises.exerciseId, schema.exercises.id))
    .where(and(eq(schema.workoutExercises.workoutId, workoutId), or(eq(schema.sets.completed, false), isNull(schema.sets.completed))))
    .all();
  return rows.some((r) => !MOBILITY_PATTERN.test(r.name));
}

function workoutIdOf(workoutExerciseId: number): number | undefined {
  return db
    .select({ workoutId: schema.workoutExercises.workoutId })
    .from(schema.workoutExercises)
    .where(eq(schema.workoutExercises.id, workoutExerciseId))
    .get()?.workoutId;
}

// Would a set write on this workout exercise count as live activity right now?
// Routes that change a set ask BEFORE the write and pass the answer to
// touchWorkoutEnd, so ticking the last open set after a long pause still counts.
export function isLiveForHeartbeat(workoutExerciseId: number, now: Date = new Date()): boolean {
  const workoutId = workoutIdOf(workoutExerciseId);
  if (workoutId === undefined) return false;
  const w = windowRow(workoutId);
  return !!w && canMoveEnd(w, now, 'heartbeat', () => hasOpenSets(workoutId));
}

// Server-side heartbeat: every logged set extends the workout's HR window to the
// last real activity. This replaces the flaky client-side markEnded() PATCH,
// which rode a fetch(keepalive) that iOS PWAs drop on background/swipe-kill —
// the reason ended_at was never persisting in practice. Only a workout that is
// live (canMoveEnd) is extended; `wasLive` is isLiveForHeartbeat's answer from
// before the write.
export function touchWorkoutEnd(workoutExerciseId: number, now: Date = new Date(), wasLive = false): void {
  const workoutId = workoutIdOf(workoutExerciseId);
  if (workoutId === undefined) return;
  bumpWorkoutEndById(workoutId, now, wasLive);
}

export function bumpWorkoutEndById(workoutId: number, now: Date = new Date(), wasLive = false): void {
  const w = windowRow(workoutId);
  if (!w) return;
  if (!wasLive && !canMoveEnd(w, now, 'heartbeat', () => hasOpenSets(workoutId))) return;
  db.update(schema.workouts)
    .set({ endedAt: now.toISOString() })
    .where(eq(schema.workouts.id, workoutId))
    .run();
}

// A workout PUT/PATCH body with `endedAt` is a client stamp: with `notes` it is
// the Finish write, on its own it is the page-hidden stamp. It is kept only if
// canMoveEnd allows it; otherwise the key is dropped and the rest of the body
// applies. `endedAt` sent together with `startedAt` is an explicit window edit
// and passes through, as does `endedAt: null`.
export function dropStaleEndedAt<T extends { startedAt?: unknown; endedAt?: unknown; notes?: unknown }>(workoutId: number, body: T): T {
  if (typeof body.endedAt !== 'string' || 'startedAt' in body) return body;
  const w = windowRow(workoutId);
  if (!w) return body;
  const kind: EndMove = 'notes' in body ? 'finish' : 'stamp';
  if (canMoveEnd(w, new Date(body.endedAt), kind, () => hasOpenSets(workoutId))) return body;
  const rest = { ...body };
  delete rest.endedAt;
  return rest;
}
