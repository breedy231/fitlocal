// The backfill's write engine (scripts/completed-backfill/apply.ts) against the
// real routes. The danger it guards against: PUT /sets/:id is also the live
// log's heartbeat, so on a workout that was started live it rewrites the
// workout's ended_at to "now". Ticking history through it must leave every
// workout's started_at / ended_at exactly as they were, also on revert, also
// when the run is interrupted. Schema from migrate.ts; values are made up.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  planBackfill,
  planResume,
  planRevert,
  toBackfillWorkout,
  toBeforeFile,
  type BackfillWorkout,
} from '../../../../scripts/completed-backfill/lib.js';
import { applyChanges, BackfillStopped, type BackfillClient } from '../../../../scripts/completed-backfill/apply.js';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-backfill-apply-${randomUUID()}.db`);
const START = '2026-02-01T18:00:00.000Z';
const END = '2026-02-01T19:05:00.000Z';

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let lift: number;

const quiet = { delayMs: 0, log: () => {}, sleep: () => Promise.resolve(), attempts: 1 };

function makeClient(over: Partial<BackfillClient> = {}): BackfillClient {
  const reply = (r: { statusCode: number; body: string }) => {
    let body: unknown = r.body;
    try { body = JSON.parse(r.body); } catch { /* keep text */ }
    return { status: r.statusCode, ok: r.statusCode >= 200 && r.statusCode < 300, body };
  };
  return {
    getWorkout: async (id) => {
      const r = await app.inject({ method: 'GET', url: `/workouts/${id}` });
      return r.statusCode === 404 ? null : toBackfillWorkout(id, r.json());
    },
    putSet: async (id, completed) => reply(await app.inject({ method: 'PUT', url: `/sets/${id}?heartbeat=0`, payload: { completed } })),
    putWorkoutEnd: async (id, startedAt, endedAt) => reply(await app.inject({ method: 'PUT', url: `/workouts/${id}`, payload: { startedAt, endedAt } })),
    ...over,
  };
}

/** A workout dated before the completed flag, optionally with live timestamps, with `n` unticked sets. */
function seed(date: string, n: number, startedAt: string | null, endedAt: string | null): number {
  const w = Number(sqlite.prepare('INSERT INTO workouts (date, started_at, ended_at) VALUES (?, ?, ?)').run(date, startedAt, endedAt).lastInsertRowid);
  const we = Number(sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)').run(w, lift).lastInsertRowid);
  for (let i = 0; i < n; i++) sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, 5, 50, 0)').run(we);
  return w;
}
const row = (id: number) => sqlite.prepare('SELECT started_at AS startedAt, ended_at AS endedAt FROM workouts WHERE id = ?').get(id) as { startedAt: string | null; endedAt: string | null };
const ticks = (id: number) => (sqlite.prepare(
  'SELECT s.completed FROM sets s JOIN workout_exercises we ON we.id = s.workout_exercise_id WHERE we.workout_id = ? ORDER BY s.id',
).all(id) as { completed: number }[]).map((r) => r.completed);
const read = async (ids: number[]): Promise<BackfillWorkout[]> => {
  const client = makeClient();
  return (await Promise.all(ids.map((id) => client.getWorkout(id)))).filter((w): w is BackfillWorkout => w !== null);
};
const fileFor = (plan: ReturnType<typeof planBackfill>) =>
  toBeforeFile(plan, { apiBase: 'http://localhost:0', createdAt: 'x', performedIds: [], performedCardioIds: [] });

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  lift = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Backfill Apply Press')").run().lastInsertRowid);
  const { workoutRoutes } = await import('./workouts.js');
  const { setRoutes } = await import('./sets.js');
  app = Fastify();
  await app.register(workoutRoutes);
  await app.register(setRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('applyChanges leaves workout timestamps exactly as they were', () => {
  it('a live-started workout keeps its real ended_at', async () => {
    const id = seed('2026-02-01', 3, START, END);
    const plan = planBackfill(await read([id]));
    expect(plan.changes).toHaveLength(1);
    const stats = await applyChanges(makeClient(), plan.changes, true, quiet);
    expect(ticks(id)).toEqual([1, 1, 1]);
    expect(row(id)).toEqual({ startedAt: START, endedAt: END });
    expect(stats).toMatchObject({ workouts: 1, setsWritten: 3 });
  });

  it('a live-started workout with NO ended_at gets null back, not the run time', async () => {
    const id = seed('2026-02-02', 2, START, null);
    const plan = planBackfill(await read([id]));
    await applyChanges(makeClient(), plan.changes, true, quiet);
    expect(ticks(id)).toEqual([1, 1]);
    expect(row(id)).toEqual({ startedAt: START, endedAt: null });
  });

  it('a workout that was never live stays without timestamps', async () => {
    const id = seed('2026-02-03', 2, null, null);
    await applyChanges(makeClient(), planBackfill(await read([id])).changes, true, quiet);
    expect(row(id)).toEqual({ startedAt: null, endedAt: null });
  });

  it('revert unticks and also leaves the timestamps alone', async () => {
    const id = seed('2026-02-04', 3, START, END);
    const plan = planBackfill(await read([id]));
    const file = fileFor(plan);
    await applyChanges(makeClient(), plan.changes, true, quiet);
    const revert = planRevert(file, await read([id]));
    await applyChanges(makeClient(), revert.changes, false, quiet);
    expect(ticks(id)).toEqual([0, 0, 0]);
    expect(row(id)).toEqual({ startedAt: START, endedAt: END });
  });

  it('stops, and says so, when the server will not give ended_at back', async () => {
    const id = seed('2026-02-05', 2, START, END);
    const plan = planBackfill(await read([id]));
    // A server that stamps on PUT /sets (no heartbeat opt-out) and ignores the restore.
    const stubborn = makeClient({
      putSet: async (setId, completed) => {
        const r = await app.inject({ method: 'PUT', url: `/sets/${setId}`, payload: { completed } });
        sqlite.prepare('UPDATE workouts SET ended_at = ? WHERE id = ?').run('2026-12-09T15:00:00.000Z', id);
        return { status: r.statusCode, ok: true, body: null };
      },
      putWorkoutEnd: async () => ({ status: 200, ok: true, body: null }),
    });
    await expect(applyChanges(stubborn, plan.changes, true, quiet)).rejects.toThrow(/ended_at.*workout \d+/s);
    sqlite.prepare('UPDATE workouts SET ended_at = ? WHERE id = ?').run(END, id);
  });

  it('refuses to start on a workout whose timestamps changed since the plan was made', async () => {
    const id = seed('2026-02-06', 2, START, END);
    const plan = planBackfill(await read([id]));
    sqlite.prepare('UPDATE workouts SET ended_at = ? WHERE id = ?').run('2026-02-01T19:30:00.000Z', id);
    await expect(applyChanges(makeClient(), plan.changes, true, quiet)).rejects.toThrow(BackfillStopped);
    expect(ticks(id)).toEqual([0, 0]);
  });
});

describe('an interrupted run can be resumed', () => {
  it('a failure mid-workout restores that workout\'s ended_at, and --resume finishes exactly the plan', async () => {
    const a = seed('2026-03-01', 4, START, END);
    const b = seed('2026-03-02', 2, null, null);
    const plan = planBackfill(await read([a, b]));
    const file = fileFor(plan);
    expect(plan.setIdsToComplete).toHaveLength(6);

    // The third write fails for good (a 500 after retries).
    let writes = 0;
    const flaky = makeClient();
    const realPut = flaky.putSet;
    flaky.putSet = async (id, completed) => (++writes === 3 ? { status: 500, ok: false, body: 'boom' } : realPut(id, completed));
    const stopped = await applyChanges(flaky, plan.changes, true, quiet).catch((e) => e);
    expect(stopped).toBeInstanceOf(BackfillStopped);
    expect(String(stopped.message)).toMatch(/--resume/);
    expect(ticks(a)).toEqual([1, 1, 0, 0]);
    expect(ticks(b)).toEqual([0, 0]);
    // Even though it stopped mid-workout, the real session end is back.
    expect(row(a)).toEqual({ startedAt: START, endedAt: END });

    // A fresh plan would now call workout `a` partial and abandon its last two sets.
    expect(planBackfill(await read([a, b])).changes.map((c) => c.workoutId)).toEqual([b]);

    // Resume from the before-file: exactly the recorded ids that are still unticked.
    const resume = planResume(file, await read([a, b]));
    expect(resume.changes.map((c) => [c.workoutId, c.setIds.length])).toEqual([[a, 2], [b, 2]]);
    await applyChanges(makeClient(), resume.changes, true, quiet);
    expect(ticks(a)).toEqual([1, 1, 1, 1]);
    expect(ticks(b)).toEqual([1, 1]);
    expect(row(a)).toEqual({ startedAt: START, endedAt: END });
    expect(planResume(file, await read([a, b])).changes).toEqual([]);
  });

  it('resume puts ended_at back when the run died after the sets but before the restore', async () => {
    const id = seed('2026-03-03', 2, START, END);
    const plan = planBackfill(await read([id]));
    const file = fileFor(plan);
    // Simulate the crash: sets ticked through the heartbeat route, ended_at left stamped.
    for (const setId of plan.setIdsToComplete) await app.inject({ method: 'PUT', url: `/sets/${setId}`, payload: { completed: true } });
    sqlite.prepare('UPDATE workouts SET ended_at = ? WHERE id = ?').run('2026-12-09T15:00:00.000Z', id);
    const resume = planResume(file, await read([id]));
    expect(resume.changes).toHaveLength(1);
    await applyChanges(makeClient(), resume.changes, true, quiet);
    expect(row(id)).toEqual({ startedAt: START, endedAt: END });
  });

  it('transient 5xx / 429 replies are retried, not fatal', async () => {
    const id = seed('2026-03-04', 2, START, END);
    const plan = planBackfill(await read([id]));
    let calls = 0;
    const flaky = makeClient();
    const realPut = flaky.putSet;
    flaky.putSet = async (setId, completed) => (++calls % 2 === 1 ? { status: calls === 1 ? 503 : 429, ok: false, body: null } : realPut(setId, completed));
    await applyChanges(flaky, plan.changes, true, { ...quiet, attempts: 3 });
    expect(ticks(id)).toEqual([1, 1]);
    expect(row(id)).toEqual({ startedAt: START, endedAt: END });
  });
});

describe('toBackfillWorkout reads what the rules need from GET /workouts/:id', () => {
  it('flags Apple-ingested sets and cardio sets', async () => {
    const w = Number(sqlite.prepare("INSERT INTO workouts (date) VALUES ('2026-09-01')").run().lastInsertRowid);
    const run = Number(sqlite.prepare("INSERT INTO exercises (name) VALUES ('Treadmill')").run().lastInsertRowid);
    const we = Number(sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0)').run(w, run).lastInsertRowid);
    sqlite.prepare("INSERT INTO sets (workout_exercise_id, reps, completed, source, external_id, duration_seconds) VALUES (?, 30, 1, 'apple_health', 'uuid-1', 1800)").run(we);
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, completed) VALUES (?, 20, 0)').run(we);
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, completed, distance_meters) VALUES (?, 20, 0, 3000)').run(we);
    const lw = Number(sqlite.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 1)').run(w, lift).lastInsertRowid);
    sqlite.prepare('INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES (?, 5, 50, 0)').run(lw);
    const [read1] = await read([w]);
    expect(read1.sets.map((s) => [s.completed, !!s.apple, !!s.cardio, !!s.measuredCardio])).toEqual([
      [true, true, true, true],
      [false, false, true, false],
      [false, false, true, true],
      [false, false, false, false],
    ]);
    // Only an Apple tick: not "partial".
    expect(planBackfill([read1]).verdicts[0].verdict).toBe('ambiguous');
  });
});
