/**
 * The write engine for the completed backfill. It talks to the server only
 * through a small client interface, so it is tested against the real routes
 * (packages/api/src/routes/completed-backfill.apply.test.ts).
 *
 * The one thing it must never do: change a workout's started_at / ended_at.
 * PUT /sets/:id is the same route the live log uses, and on the server code
 * that is in production when the backfill runs it "heartbeats": for a workout
 * that has a started_at it writes ended_at = now. Left alone, that would
 * replace the real end of every live-started session the backfill touches,
 * stretch its heart-rate window to today, and make it read as active to the
 * deploy guard. So, per workout:
 *
 *   1. re-read it and refuse to start if its timestamps differ from the plan;
 *   2. write its sets, one at a time;
 *   3. re-read; if ended_at moved, PUT the recorded value back (null included);
 *   4. re-read again and verify the timestamps and every set. Stop on mismatch.
 *
 * If a set write fails, step 3 still runs for that workout before stopping.
 * The window in which ended_at holds the wrong value is one workout's writes.
 */

import type { BackfillWorkout, WorkoutChange } from './lib.js';

export interface Reply {
  status: number;
  ok: boolean;
  body: unknown;
}

export interface BackfillClient {
  /** null when the workout no longer exists. */
  getWorkout(id: number): Promise<BackfillWorkout | null>;
  putSet(setId: number, completed: boolean): Promise<Reply>;
  /**
   * PUT /workouts/:id { startedAt, endedAt }. startedAt is sent unchanged so the
   * server's stale-endedAt guard treats this as an explicit edit, not a heartbeat.
   */
  putWorkoutEnd(workoutId: number, startedAt: string | null, endedAt: string | null): Promise<Reply>;
}

export class BackfillStopped extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackfillStopped';
  }
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const retryable = (status: number) => status === 429 || status >= 500;

/** Retry 429 / 5xx with exponential backoff (1s, 2s, 4s, ...). A 4xx is an answer and is returned at once. */
export async function withRetry(
  call: () => Promise<Reply>,
  opts: { attempts?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<Reply> {
  const attempts = opts.attempts ?? 5;
  const sleep = opts.sleep ?? realSleep;
  let reply = await call();
  for (let attempt = 1; attempt < attempts && retryable(reply.status); attempt++) {
    await sleep(1000 * 2 ** (attempt - 1));
    reply = await call();
  }
  return reply;
}

export interface ApplyOptions {
  /** Pause after every write, so a single small machine is never flooded. */
  delayMs?: number;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  /** Shown in the stop message, e.g. the --resume command. */
  resumeHint?: string;
}

export interface ApplyStats {
  workouts: number;
  setsWritten: number;
  /** Workouts whose ended_at the server moved and the engine put back. */
  endRestored: number;
}

const show = (v: string | null) => (v === null ? 'null' : v);

export async function applyChanges(
  client: BackfillClient,
  changes: WorkoutChange[],
  completed: boolean,
  opts: ApplyOptions = {},
): Promise<ApplyStats> {
  const sleep = opts.sleep ?? realSleep;
  const delayMs = opts.delayMs ?? 0;
  const log = opts.log ?? (() => {});
  const retry = { attempts: opts.attempts, sleep };
  const stats: ApplyStats = { workouts: 0, setsWritten: 0, endRestored: 0 };
  const total = changes.reduce((n, c) => n + c.setIds.length, 0);
  const hint = opts.resumeHint ? `\n${opts.resumeHint}` : '\nRe-run with --resume <before-file> to finish exactly this plan.';
  const stop = (message: string): never => {
    throw new BackfillStopped(`${message}\nStopped after ${stats.setsWritten} of ${total} sets, ${stats.workouts} of ${changes.length} workouts.${hint}`);
  };

  /** Put ended_at back if it moved. Returns an error message, or null when the workout's timestamps are right. */
  const restore = async (c: WorkoutChange): Promise<string | null> => {
    let now = await client.getWorkout(c.workoutId);
    if (!now) return `workout ${c.workoutId} disappeared during the run`;
    if (now.startedAt !== c.startedAt) {
      return `started_at of workout ${c.workoutId} changed (${show(c.startedAt)} -> ${show(now.startedAt)}); it is not something this tool writes`;
    }
    if (now.endedAt !== c.endedAt) {
      const reply = await withRetry(() => client.putWorkoutEnd(c.workoutId, c.startedAt, c.endedAt), retry);
      if (!reply.ok) return `could not put ended_at back on workout ${c.workoutId}: PUT /workouts/${c.workoutId} returned ${reply.status}. It must be ${show(c.endedAt)}`;
      stats.endRestored++;
      now = await client.getWorkout(c.workoutId);
      if (!now) return `workout ${c.workoutId} disappeared during the run`;
      if (now.endedAt !== c.endedAt) {
        return `ended_at of workout ${c.workoutId} is ${show(now.endedAt)} and the server did not accept ${show(c.endedAt)} back. Fix it by hand before going on`;
      }
    }
    return null;
  };

  for (const c of changes) {
    // 1. Nothing is written to a workout that changed since the plan was made.
    const before = await client.getWorkout(c.workoutId);
    if (!before) stop(`Workout ${c.workoutId} no longer exists.`);
    const ids = new Set(before!.sets.map((s) => s.id));
    const gone = c.setIds.filter((id) => !ids.has(id));
    if (gone.length > 0) stop(`Workout ${c.workoutId}: ${gone.length} planned set(s) no longer exist. Make a new plan.`);
    if (c.setIds.length > 0 && (before!.startedAt !== c.startedAt || before!.endedAt !== c.endedAt)) {
      stop(`Workout ${c.workoutId} changed since the plan was made (its started_at / ended_at differ). Nothing was written to it. Make a new plan.`);
    }

    // 2. Its sets.
    let failure: string | null = null;
    for (const setId of c.setIds) {
      const reply = await withRetry(() => client.putSet(setId, completed), retry);
      if (!reply.ok) {
        failure = `PUT /sets/${setId} returned ${reply.status}: ${JSON.stringify(reply.body ?? '').slice(0, 200)}`;
        break;
      }
      stats.setsWritten++;
      if (delayMs > 0) await sleep(delayMs);
    }

    // 3. Timestamps back, also when a set write failed.
    const restoreError = await restore(c);
    if (failure) stop(`${failure}${restoreError ? `\nAND ${restoreError}.` : `\nWorkout ${c.workoutId}'s ended_at was checked and is unchanged.`}`);
    if (restoreError) stop(`${restoreError}.`);

    // 4. Verify the sets.
    const after = await client.getWorkout(c.workoutId);
    const state = new Map((after?.sets ?? []).map((s) => [s.id, s.completed]));
    const wrong = c.setIds.filter((id) => state.get(id) !== completed);
    if (!after || wrong.length > 0) stop(`Workout ${c.workoutId}: ${wrong.length} set(s) do not read back as completed = ${completed}.`);
    if (after!.startedAt !== c.startedAt || after!.endedAt !== c.endedAt) stop(`Workout ${c.workoutId}: ended_at / started_at do not read back as recorded.`);

    stats.workouts++;
    if (stats.workouts % 50 === 0) log(`  ${stats.workouts} of ${changes.length} workouts, ${stats.setsWritten} of ${total} sets`);
  }
  return stats;
}

/**
 * GET /workouts orders by date only, so workouts sharing a date have no fixed
 * order and limit/offset pages could repeat one and skip another. Every row of
 * a full walk must be a different workout, and two full walks must agree.
 */
export function checkListing(firstPass: number[][], secondPass: number[][]): number[] {
  const rows = firstPass.flat();
  const unique = new Set(rows);
  if (unique.size !== rows.length) {
    throw new Error(`The workout list returned ${rows.length} rows but ${unique.size} different workouts: paging repeated some and may have skipped others. Nothing was done; run again.`);
  }
  const second = new Set(secondPass.flat());
  if (second.size !== unique.size || secondPass.flat().length !== second.size || [...unique].some((id) => !second.has(id))) {
    throw new Error('Two passes over the workout list did not return the same workouts (the list changed or paging is unstable). Nothing was done; run again.');
  }
  return [...unique].sort((a, b) => a - b);
}
