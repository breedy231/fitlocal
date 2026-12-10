// The workout log page's riskiest server round-trips, pinned end to end:
// swap (incl. the same slot twice, and swap then add), add mid-workout, finish,
// cardio sets, and the Obsidian import route. Each test sends the same request
// bodies the log page sends (built in packages/web/src/lib/workout/exercise-ops.ts
// and workout-cache.ts)
// and then reads the workout back the way a reload would (GET /workouts/:id).
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH (CLAUDE.md), never
// the dev or production DB.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-logflow-${randomUUID()}.db`);

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;

// Exercise ids, keyed by a short label.
const ex: Record<string, number> = {};

const EXERCISES: Record<string, string> = {
  bench: 'LogFlow Bench Press',
  inclineBench: 'LogFlow Incline Bench Press',
  chestFly: 'LogFlow Chest Fly',
  squat: 'LogFlow Back Squat',
  crunch: 'LogFlow Reverse Crunch',
  treadmill: 'LogFlow Treadmill Walk',
  bike: 'LogFlow Stationary Bike',
  elliptical: 'LogFlow Elliptical',
};

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const dbMod = await import('../db.js');
  sqlite = dbMod.sqlite;
  // A fresh DB may come with a seeded catalog; the tests only rely on these.
  for (const [key, name] of Object.entries(EXERCISES)) {
    ex[key] = Number(sqlite.prepare('INSERT INTO exercises (name) VALUES (?)').run(name).lastInsertRowid);
  }
  const { applyErrorHandler } = await import('../lib/http.js');
  const { workoutRoutes } = await import('./workouts.js');
  const { setRoutes } = await import('./sets.js');
  const { exerciseRoutes } = await import('./exercises.js');
  const { generateRoutes } = await import('./generate.js');
  const { importRoutes } = await import('./import.js');
  app = Fastify();
  applyErrorHandler(app);
  // Same parser server.ts registers for the Obsidian paste import.
  app.addContentTypeParser('text/plain', { parseAs: 'string' }, (_req, body, done) => done(null, body));
  await app.register(workoutRoutes);
  await app.register(setRoutes);
  await app.register(exerciseRoutes);
  await app.register(generateRoutes);
  await app.register(importRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

interface SetOut {
  id: number;
  reps: number | null;
  weightKg: number | null;
  completed: boolean;
  durationSeconds: number | null;
  distanceMeters: number | null;
  resistance: number | null;
  source: string | null;
  externalId: string | null;
  energyKcal: number | null;
}
interface ExerciseOut {
  id: number;
  exerciseId: number;
  displayOrder: number;
  supersetGroup: number | null;
  prWeightKg: number | null;
  exercise: { name: string };
  sets: SetOut[];
}
interface WorkoutOut { id: number; notes: string | null; endedAt: string | null; exercises: ExerciseOut[] }

let dateSeq = 0;
/** A workout on its own past date, started the way the generate page starts one. */
async function startWorkout(plan: { key: string; sets: number; supersetGroup?: number }[]): Promise<WorkoutOut> {
  // Day N of 2025 as a real date (the 32nd workout is Feb 1, not "2025-01-32").
  const date = new Date(Date.UTC(2025, 0, ++dateSeq)).toISOString().slice(0, 10);
  const res = await app.inject({
    method: 'POST', url: '/workouts/start',
    payload: {
      date,
      exercises: plan.map((p, i) => ({
        exerciseId: ex[p.key],
        displayOrder: i,
        supersetGroup: p.supersetGroup ?? null,
        sets: Array.from({ length: p.sets }, () => ({ reps: 8, weightKg: 40 })),
      })),
    },
  });
  expect(res.statusCode).toBe(201);
  return getWorkout(res.json().id);
}

async function getWorkout(id: number): Promise<WorkoutOut> {
  const res = await app.inject({ method: 'GET', url: `/workouts/${id}` });
  expect(res.statusCode).toBe(200);
  return res.json();
}

/** The log page's swap request. */
function swap(w: WorkoutOut, old: ExerciseOut, toKey: string, index: number, reason = 'equipment') {
  return app.inject({
    method: 'POST', url: `/workouts/${w.id}/exercises`,
    payload: {
      exerciseId: ex[toKey],
      displayOrder: old.sets.length > 0 ? index : 0,
      supersetGroup: old.supersetGroup,
      swapReason: reason,
      sets: old.sets.map((s) => ({ reps: s.reps, weightKg: 0 })),
      replaceWorkoutExerciseId: old.id,
    },
  });
}

/** The log page's add request: three default sets, appended. */
function add(w: WorkoutOut, key: string, exerciseCount: number) {
  return app.inject({
    method: 'POST', url: `/workouts/${w.id}/exercises`,
    payload: { exerciseId: ex[key], displayOrder: exerciseCount, sets: [0, 1, 2].map(() => ({ reps: 10, weightKg: 0 })) },
  });
}

/** The log page's set save: the full editable field list. */
function saveSet(s: SetOut, patch: Partial<SetOut> = {}) {
  const v = { ...s, ...patch };
  return app.inject({
    method: 'PATCH', url: `/sets/${s.id}`,
    payload: { reps: v.reps, weightKg: v.weightKg, rpe: null, distanceMeters: v.distanceMeters, resistance: v.resistance, completed: !!v.completed },
  });
}

const names = (w: WorkoutOut) => w.exercises.map((e) => e.exercise.name);
const totalSets = (workoutId: number) =>
  (sqlite.prepare(
    'SELECT COUNT(*) c FROM sets s JOIN workout_exercises we ON s.workout_exercise_id = we.id WHERE we.workout_id = ?',
  ).get(workoutId) as { c: number }).c;

describe('swap an exercise mid-workout', () => {
  it('replaces the slot in place: same position, set count and superset group; old sets are gone', async () => {
    const w = await startWorkout([
      { key: 'squat', sets: 2 },
      { key: 'bench', sets: 3, supersetGroup: 1 },
      { key: 'crunch', sets: 2, supersetGroup: 1 },
    ]);
    const res = await swap(w, w.exercises[1], 'inclineBench', 1);
    expect(res.statusCode).toBe(201);
    expect(res.json().sets).toHaveLength(3);

    const after = await getWorkout(w.id);
    expect(names(after)).toEqual([EXERCISES.squat, EXERCISES.inclineBench, EXERCISES.crunch]);
    expect(after.exercises[1].supersetGroup).toBe(1);
    expect(after.exercises[1].sets.map((s) => s.completed)).toEqual([false, false, false]);
    expect(totalSets(w.id)).toBe(7);
    expect(sqlite.prepare('SELECT swap_reason r FROM workout_exercises WHERE id = ?').get(after.exercises[1].id)).toEqual({ r: 'equipment' });
  });

  it('swapping the same slot twice leaves exactly one exercise in that slot', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 2 }, { key: 'bench', sets: 3 }, { key: 'crunch', sets: 2 }]);
    expect((await swap(w, w.exercises[1], 'inclineBench', 1)).statusCode).toBe(201);
    const mid = await getWorkout(w.id);
    expect((await swap(mid, mid.exercises[1], 'chestFly', 1, 'variation')).statusCode).toBe(201);

    const after = await getWorkout(w.id);
    expect(names(after)).toEqual([EXERCISES.squat, EXERCISES.chestFly, EXERCISES.crunch]);
    expect(after.exercises[1].sets).toHaveLength(3);
    expect(totalSets(w.id)).toBe(7);
  });

  it('a repeated swap of an already-replaced exercise (double tap, retry) is refused and writes nothing', async () => {
    const w = await startWorkout([{ key: 'bench', sets: 3 }, { key: 'crunch', sets: 2 }]);
    const stale = w.exercises[0];
    expect((await swap(w, stale, 'inclineBench', 0)).statusCode).toBe(201);
    const res = await swap(w, stale, 'chestFly', 0);
    expect(res.statusCode).toBe(404);
    const after = await getWorkout(w.id);
    expect(names(after)).toEqual([EXERCISES.inclineBench, EXERCISES.crunch]);
    expect(totalSets(w.id)).toBe(5);
  });

  it('swap then add: the swapped slot keeps its place and the added exercise goes last', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 2 }, { key: 'bench', sets: 3 }]);
    expect((await swap(w, w.exercises[0], 'crunch', 0)).statusCode).toBe(201);
    expect((await add(w, 'chestFly', 2)).statusCode).toBe(201);

    const after = await getWorkout(w.id);
    expect(names(after)).toEqual([EXERCISES.crunch, EXERCISES.bench, EXERCISES.chestFly]);
    expect(after.exercises.map((e) => e.sets.length)).toEqual([2, 3, 3]);
  });

  it('add then swap the added exercise, then swap it again', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 2 }]);
    expect((await add(w, 'bench', 1)).statusCode).toBe(201);
    let cur = await getWorkout(w.id);
    expect((await swap(cur, cur.exercises[1], 'inclineBench', 1)).statusCode).toBe(201);
    cur = await getWorkout(w.id);
    expect((await swap(cur, cur.exercises[1], 'chestFly', 1)).statusCode).toBe(201);

    const after = await getWorkout(w.id);
    expect(names(after)).toEqual([EXERCISES.squat, EXERCISES.chestFly]);
    expect(after.exercises[1].sets).toHaveLength(3);
  });

  it("leaves the other exercises' logged sets untouched", async () => {
    const w = await startWorkout([{ key: 'squat', sets: 2 }, { key: 'bench', sets: 2 }]);
    const done = w.exercises[0].sets[0];
    expect((await saveSet(done, { reps: 6, weightKg: 60, completed: true })).statusCode).toBe(200);
    expect((await swap(w, w.exercises[1], 'inclineBench', 1)).statusCode).toBe(201);

    const after = await getWorkout(w.id);
    expect(after.exercises[0].sets[0]).toMatchObject({ id: done.id, reps: 6, weightKg: 60, completed: true });
  });

  it('swapped-in sets start at weight 0 with the old reps when there is no history', async () => {
    const w = await startWorkout([{ key: 'bench', sets: 2 }]);
    const res = await swap(w, w.exercises[0], 'chestFly', 0);
    expect(res.json().sets.map((s: SetOut) => [s.reps, s.weightKg])).toEqual([[8, 0], [8, 0]]);
  });
});

describe('swap position after finished exercises have sunk', () => {
  // The server keeps the replaced row's display_order for a swap and ignores the
  // body's displayOrder (the log page sends its on-screen index, which sinks).
  it('a swap keeps its position after a reload, even when finished exercises have sunk on screen', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 1 }, { key: 'crunch', sets: 1 }, { key: 'bench', sets: 1 }, { key: 'chestFly', sets: 1 }]);
    // Squat and Crunch are finished, so the screen shows: Bench, Chest Fly, Squat, Crunch.
    await saveSet(w.exercises[0].sets[0], { completed: true });
    await saveSet(w.exercises[1].sets[0], { completed: true });
    // Swap Chest Fly (on-screen index 1) for Incline Bench.
    expect((await swap(w, w.exercises[3], 'inclineBench', 1)).statusCode).toBe(201);

    const reloaded = names(await getWorkout(w.id));
    // On screen (before and after the reload's own sink) Bench stays above the swapped-in exercise.
    expect(reloaded.indexOf(EXERCISES.bench)).toBeLessThan(reloaded.indexOf(EXERCISES.inclineBench));
  });

  /** Squat 0, Crunch 1, Bench 2, Chest Fly 3, with Squat and Crunch finished. */
  async function sunkWorkout() {
    const w = await startWorkout([{ key: 'squat', sets: 1 }, { key: 'crunch', sets: 1 }, { key: 'bench', sets: 1 }, { key: 'chestFly', sets: 1 }]);
    await saveSet(w.exercises[0].sets[0], { completed: true });
    await saveSet(w.exercises[1].sets[0], { completed: true });
    return w;
  }

  it('reloads in the server order, with the new row at the replaced row\'s displayOrder', async () => {
    const w = await sunkWorkout();
    expect((await swap(w, w.exercises[3], 'inclineBench', 1)).statusCode).toBe(201);
    const reloaded = await getWorkout(w.id);
    expect(names(reloaded)).toEqual([EXERCISES.squat, EXERCISES.crunch, EXERCISES.bench, EXERCISES.inclineBench]);
    expect(reloaded.exercises[3].displayOrder).toBe(3);
  });

  it('ignores a wrong or missing displayOrder on a swap', async () => {
    const w = await sunkWorkout();
    const body = (old: ExerciseOut, toKey: string) => ({
      exerciseId: ex[toKey], supersetGroup: old.supersetGroup, swapReason: 'equipment',
      sets: old.sets.map((s) => ({ reps: s.reps, weightKg: 0 })), replaceWorkoutExerciseId: old.id,
    });
    const wrong = await app.inject({ method: 'POST', url: `/workouts/${w.id}/exercises`, payload: { ...body(w.exercises[3], 'inclineBench'), displayOrder: 99 } });
    expect(wrong.statusCode).toBe(201);
    const missing = await app.inject({ method: 'POST', url: `/workouts/${w.id}/exercises`, payload: body(w.exercises[2], 'crunch') });
    expect(missing.statusCode).toBe(201);
    const reloaded = await getWorkout(w.id);
    expect(names(reloaded)).toEqual([EXERCISES.squat, EXERCISES.crunch, EXERCISES.crunch, EXERCISES.inclineBench]);
    expect(reloaded.exercises.map((e) => e.displayOrder)).toEqual([0, 1, 2, 3]);
  });

  it('the legacy shape (no sets) also takes the replaced row\'s slot', async () => {
    const w = await sunkWorkout();
    const res = await app.inject({
      method: 'POST', url: `/workouts/${w.id}/exercises`,
      payload: { exerciseId: ex.inclineBench, displayOrder: 1, replaceWorkoutExerciseId: w.exercises[3].id },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().displayOrder).toBe(3);
    expect(names(await getWorkout(w.id))).toEqual([EXERCISES.squat, EXERCISES.crunch, EXERCISES.bench, EXERCISES.inclineBench]);
  });

  it('swapping the same slot twice keeps the slot both times', async () => {
    const w = await sunkWorkout();
    expect((await swap(w, w.exercises[3], 'inclineBench', 1)).statusCode).toBe(201);
    const once = await getWorkout(w.id);
    expect((await swap(once, once.exercises[3], 'treadmill', 0)).statusCode).toBe(201);
    const twice = await getWorkout(w.id);
    expect(names(twice)).toEqual([EXERCISES.squat, EXERCISES.crunch, EXERCISES.bench, EXERCISES.treadmill]);
    expect(twice.exercises[3].displayOrder).toBe(3);
  });
});

describe('swap candidates (GET /generate-workout/replace)', () => {
  async function candidates(exerciseId: number, excludeIds: number[] = []): Promise<{ id: number; name: string }[]> {
    const q = `/generate-workout/replace?exerciseId=${exerciseId}${excludeIds.length ? `&excludeIds=${excludeIds.join(',')}` : ''}`;
    const res = await app.inject({ method: 'GET', url: q });
    expect(res.statusCode).toBe(200);
    return res.json().alternatives;
  }

  it('never offers the exercise itself or one already in the workout', async () => {
    const alts = await candidates(ex.bench, [ex.inclineBench]);
    const ids = alts.map((a) => a.id);
    expect(ids).not.toContain(ex.bench);
    expect(ids).not.toContain(ex.inclineBench);
    expect(ids).toContain(ex.chestFly);
  });

  it('a strength exercise is never offered cardio', async () => {
    const alts = await candidates(ex.bench);
    const cardioIds = [ex.treadmill, ex.bike, ex.elliptical];
    expect(alts.filter((a) => cardioIds.includes(a.id))).toEqual([]);
  });

  it('a cardio exercise is only offered other cardio', async () => {
    const alts = await candidates(ex.treadmill);
    const ids = alts.map((a) => a.id);
    expect(ids).toContain(ex.bike);
    expect(ids).not.toContain(ex.treadmill);
    const strengthIds = [ex.bench, ex.inclineBench, ex.chestFly, ex.squat, ex.crunch];
    expect(alts.filter((a) => strengthIds.includes(a.id))).toEqual([]);
  });

  it('works for an exercise that was itself swapped in (the #137 "Loading forever" case)', async () => {
    const w = await startWorkout([{ key: 'bench', sets: 2 }, { key: 'squat', sets: 2 }]);
    expect((await swap(w, w.exercises[0], 'inclineBench', 0)).statusCode).toBe(201);
    const after = await getWorkout(w.id);
    const swappedIn = after.exercises[0].exerciseId;
    const others = after.exercises.filter((e) => e.exerciseId !== swappedIn).map((e) => e.exerciseId);
    const alts = await candidates(swappedIn, others);
    expect(alts.length).toBeGreaterThan(0);
    expect(alts.map((a) => a.id)).not.toContain(swappedIn);
  });

  // The log page builds the swapped-in exercise from the picked alternative, so
  // the alternative must carry the same muscles a reload (GET /workouts/:id) gives.
  it('each alternative carries its primaryMuscles, [] when the exercise has none or they are unreadable', async () => {
    sqlite.prepare('UPDATE exercises SET primary_muscles = ? WHERE id = ?').run('["chest","shoulders"]', ex.inclineBench);
    sqlite.prepare('UPDATE exercises SET primary_muscles = ? WHERE id = ?').run('{bad', ex.chestFly);
    try {
      const res = await app.inject({ method: 'GET', url: `/generate-workout/replace?exerciseId=${ex.bench}` });
      const alts: { id: number; primaryMuscles?: unknown }[] = res.json().alternatives;
      const incline = alts.find((a) => a.id === ex.inclineBench);
      expect(incline?.primaryMuscles).toEqual(['chest', 'shoulders']);
      expect(alts.find((a) => a.id === ex.chestFly)?.primaryMuscles).toEqual([]);
      for (const a of alts) expect(Array.isArray(a.primaryMuscles)).toBe(true);

      const w = await startWorkout([{ key: 'bench', sets: 1 }]);
      expect((await swap(w, w.exercises[0], 'inclineBench', 0)).statusCode).toBe(201);
      const reloaded = (await getWorkout(w.id)).exercises[0].exercise as { name: string; primaryMuscles?: string[] };
      expect(reloaded.primaryMuscles).toEqual(incline?.primaryMuscles);
    } finally {
      sqlite.prepare("UPDATE exercises SET primary_muscles = '[]' WHERE id IN (?, ?)").run(ex.inclineBench, ex.chestFly);
    }
  });

  // The log page carries restSeconds from the picked alternative / search result
  // into the local entry; these pin that all three sources agree.
  it.each([
    ['a saved rest time', 150, 150, 150],
    ['no saved rest time', null, 60, null],
  ])('restSeconds agrees across the alternative, search and reload: %s', async (_label, stored, altRest, searchRest) => {
    sqlite.prepare('UPDATE exercises SET rest_seconds = ? WHERE id = ?').run(stored, ex.inclineBench);
    try {
      const res = await app.inject({ method: 'GET', url: `/generate-workout/replace?exerciseId=${ex.bench}` });
      const alts: { id: number; restSeconds?: number }[] = res.json().alternatives;
      expect(alts.find((a) => a.id === ex.inclineBench)?.restSeconds).toBe(altRest);

      const found = await app.inject({ method: 'GET', url: `/exercises/search?q=${encodeURIComponent('LogFlow Incline')}` });
      expect(found.statusCode).toBe(200);
      expect(found.json().find((r: { id: number }) => r.id === ex.inclineBench)?.restSeconds).toBe(searchRest);

      const w = await startWorkout([{ key: 'bench', sets: 1 }]);
      expect((await swap(w, w.exercises[0], 'inclineBench', 0)).statusCode).toBe(201);
      const reloaded = (await getWorkout(w.id)).exercises[0] as unknown as { restSeconds: number };
      expect(reloaded.restSeconds).toBe(altRest);
    } finally {
      sqlite.prepare('UPDATE exercises SET rest_seconds = 60 WHERE id = ?').run(ex.inclineBench); // the column default
    }
  });

  it('GET /workouts/:id reads malformed or non-array muscle/equipment text as lists, and good data unchanged', async () => {
    sqlite.prepare('UPDATE exercises SET primary_muscles = ?, secondary_muscles = ?, equipment = ? WHERE id = ?')
      .run('{bad', '"chest"', '[1,"barbell"]', ex.chestFly);
    sqlite.prepare('UPDATE exercises SET primary_muscles = ?, secondary_muscles = ?, equipment = ? WHERE id = ?')
      .run('["chest"]', '["triceps","shoulders"]', '["barbell","bench"]', ex.bench);
    try {
      const w = await startWorkout([{ key: 'chestFly', sets: 1 }, { key: 'bench', sets: 1 }]);
      const [fly, bench] = (await getWorkout(w.id)).exercises.map((e) => e.exercise as { primaryMuscles: string[]; secondaryMuscles: string[]; equipment: string[] });
      expect(fly).toMatchObject({ primaryMuscles: [], secondaryMuscles: [], equipment: ['barbell'] });
      expect(bench).toMatchObject({ primaryMuscles: ['chest'], secondaryMuscles: ['triceps', 'shoulders'], equipment: ['barbell', 'bench'] });
    } finally {
      sqlite.prepare("UPDATE exercises SET primary_muscles = '[]', secondary_muscles = '[]', equipment = '[]' WHERE id IN (?, ?)").run(ex.chestFly, ex.bench);
    }
  });

  it('unknown exercise id is a 404, missing id a 400', async () => {
    expect((await app.inject({ method: 'GET', url: '/generate-workout/replace?exerciseId=99999999' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/generate-workout/replace' })).statusCode).toBe(400);
  });
});

describe('add an exercise mid-workout', () => {
  it('appends it with three unticked default sets', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 2 }, { key: 'bench', sets: 2 }]);
    const res = await add(w, 'crunch', 2);
    expect(res.statusCode).toBe(201);
    const after = await getWorkout(w.id);
    expect(names(after)).toEqual([EXERCISES.squat, EXERCISES.bench, EXERCISES.crunch]);
    expect(after.exercises[2].sets.map((s) => [s.reps, s.weightKg, s.completed])).toEqual([[10, 0, false], [10, 0, false], [10, 0, false]]);
  });

  it('adding the same exercise twice makes two separate entries', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 1 }]);
    const a = (await add(w, 'crunch', 1)).json();
    const b = (await add(w, 'crunch', 2)).json();
    expect(a.id).not.toBe(b.id);
    const after = await getWorkout(w.id);
    expect(names(after)).toEqual([EXERCISES.squat, EXERCISES.crunch, EXERCISES.crunch]);
    expect(after.exercises.map((e) => e.sets.length)).toEqual([1, 3, 3]);
  });

  it('remove one, then add: the added exercise still reads back last', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 2 }, { key: 'bench', sets: 2 }, { key: 'crunch', sets: 2 }]);
    expect((await app.inject({ method: 'DELETE', url: `/workout-exercises/${w.exercises[0].id}` })).statusCode).toBe(204);
    // The page appends at displayOrder = remaining count (2), which ties with Crunch.
    expect((await add(w, 'chestFly', 2)).statusCode).toBe(201);
    const after = await getWorkout(w.id);
    expect(names(after)).toEqual([EXERCISES.bench, EXERCISES.crunch, EXERCISES.chestFly]);
  });

  it('adding to a workout that does not exist is an error and writes nothing', async () => {
    const before = (sqlite.prepare('SELECT COUNT(*) c FROM workout_exercises').get() as { c: number }).c;
    const res = await app.inject({
      method: 'POST', url: '/workouts/99999999/exercises',
      payload: { exerciseId: ex.bench, displayOrder: 0, sets: [{ reps: 10, weightKg: 0 }] },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect((sqlite.prepare('SELECT COUNT(*) c FROM workout_exercises').get() as { c: number }).c).toBe(before);
  });
});

describe('finish a workout', () => {
  async function finish(w: WorkoutOut) {
    for (const e of w.exercises) {
      for (const s of e.sets) expect((await saveSet(s, { completed: true })).statusCode).toBe(200);
    }
    const res = await app.inject({
      method: 'PUT', url: `/workouts/${w.id}`,
      payload: { notes: w.notes || 'Completed', endedAt: '2025-01-01T18:00:00.000Z' },
    });
    expect(res.statusCode).toBe(200);
  }
  const uncompleted = (workoutId: number) =>
    (sqlite.prepare(
      'SELECT COUNT(*) c FROM sets s JOIN workout_exercises we ON s.workout_exercise_id = we.id WHERE we.workout_id = ? AND s.completed = 0',
    ).get(workoutId) as { c: number }).c;

  it('"mark all done" completes every set, including swapped-in and added ones (#73)', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 2 }, { key: 'bench', sets: 2 }]);
    expect((await swap(w, w.exercises[1], 'inclineBench', 1)).statusCode).toBe(201);
    expect((await add(w, 'crunch', 2)).statusCode).toBe(201);
    const cur = await getWorkout(w.id);
    expect(uncompleted(w.id)).toBe(7);

    await finish(cur);
    const after = await getWorkout(w.id);
    expect(after.exercises.flatMap((e) => e.sets).every((s) => s.completed)).toBe(true);
    expect(uncompleted(w.id)).toBe(0);
    expect(after.notes).toBe('Completed');
    // These workouts are back-dated (2025-01-xx, no started_at), so the finish
    // stamp is not applied: only a workout live right now gets an end time
    // (session-window.test.ts covers the live case).
    expect(after.endedAt).toBeNull();
  });

  it('finishing keeps the reps and weight that were logged', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 2 }]);
    const [a, b] = w.exercises[0].sets;
    await saveSet(a, { reps: 5, weightKg: 62.5, completed: true });
    await finish({ ...w, exercises: [{ ...w.exercises[0], sets: [{ ...a, reps: 5, weightKg: 62.5, completed: true }, b] }] });
    const after = await getWorkout(w.id);
    expect(after.exercises[0].sets.map((s) => [s.reps, s.weightKg, s.completed])).toEqual([[5, 62.5, true], [8, 40, true]]);
  });

  it('finishing does not overwrite existing workout notes', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 1 }]);
    await app.inject({ method: 'PATCH', url: `/workouts/${w.id}`, payload: { notes: 'legs day' } });
    await finish(await getWorkout(w.id));
    expect((await getWorkout(w.id)).notes).toBe('legs day');
  });

  it('"remove unfinished": deleting a set and a whole exercise leaves only the done sets', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 3 }, { key: 'bench', sets: 2 }]);
    await saveSet(w.exercises[0].sets[0], { completed: true });
    // planFinish: squat keeps its done set, bench (nothing done) goes whole.
    expect((await app.inject({ method: 'DELETE', url: `/workout-exercises/${w.exercises[1].id}` })).statusCode).toBe(204);
    for (const s of w.exercises[0].sets.slice(1)) {
      expect((await app.inject({ method: 'DELETE', url: `/sets/${s.id}` })).statusCode).toBe(204);
    }
    await finish(await getWorkout(w.id));
    const after = await getWorkout(w.id);
    expect(names(after)).toEqual([EXERCISES.squat]);
    expect(after.exercises[0].sets).toHaveLength(1);
    expect(totalSets(w.id)).toBe(1);
    expect(uncompleted(w.id)).toBe(0);
  });

  it('deleting an already-deleted set or exercise (offline replay) is still a 204', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 1 }]);
    const setId = w.exercises[0].sets[0].id;
    await app.inject({ method: 'DELETE', url: `/sets/${setId}` });
    expect((await app.inject({ method: 'DELETE', url: `/sets/${setId}` })).statusCode).toBe(204);
    await app.inject({ method: 'DELETE', url: `/workout-exercises/${w.exercises[0].id}` });
    expect((await app.inject({ method: 'DELETE', url: `/workout-exercises/${w.exercises[0].id}` })).statusCode).toBe(204);
  });
});

describe('cardio entries', () => {
  it('distance, incline and minutes round-trip; no weight is invented', async () => {
    const w = await startWorkout([{ key: 'squat', sets: 1 }]);
    const res = await app.inject({
      method: 'POST', url: `/workouts/${w.id}/exercises`,
      payload: { exerciseId: ex.treadmill, displayOrder: 1, sets: [{ reps: 45, weightKg: null }] },
    });
    const set: SetOut = res.json().sets[0];
    // 2.5 miles, incline 3, 45 minutes (cardio keeps minutes in `reps`).
    expect((await saveSet({ ...set, completed: false }, { distanceMeters: 4023.36, resistance: 3, completed: true })).statusCode).toBe(200);

    const after = await getWorkout(w.id);
    expect(after.exercises[1].sets[0]).toMatchObject({ reps: 45, weightKg: null, distanceMeters: 4023.36, resistance: 3, completed: true });
  });

  it('duration in seconds can be saved on its own', async () => {
    const w = await startWorkout([{ key: 'bike', sets: 1 }]);
    const set = w.exercises[0].sets[0];
    const res = await app.inject({ method: 'PATCH', url: `/sets/${set.id}`, payload: { durationSeconds: 1800 } });
    expect(res.statusCode).toBe(200);
    expect((await getWorkout(w.id)).exercises[0].sets[0].durationSeconds).toBe(1800);
  });

  it('a cardio exercise has no PR weight, so it can never trigger the PR celebration', async () => {
    const first = await startWorkout([{ key: 'elliptical', sets: 1 }]);
    await saveSet(first.exercises[0].sets[0], { reps: 30, weightKg: null, distanceMeters: 3000, completed: true });
    const second = await startWorkout([{ key: 'elliptical', sets: 1 }]);
    expect(second.exercises[0].prWeightKg).toBeNull();
  });

  describe('Apple-measured cardio', () => {
    async function withAppleSet() {
      const w = await startWorkout([{ key: 'squat', sets: 1 }]);
      const weId = Number(sqlite.prepare(
        'INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 1)',
      ).run(w.id, ex.treadmill).lastInsertRowid);
      // Same columns POST /workout-sessions writes for an Apple workout.
      const setId = Number(sqlite.prepare(
        `INSERT INTO sets (workout_exercise_id, reps, duration_seconds, distance_meters, energy_kcal, completed, source, external_id)
         VALUES (?, 32, 1930, 5000, 410, 1, 'apple_health', ?)`,
      ).run(weId, `apple-${randomUUID()}`).lastInsertRowid);
      return { w: await getWorkout(w.id), setId };
    }

    it('reads back as a completed set with its source, and no weight', async () => {
      const { w } = await withAppleSet();
      const s = w.exercises[1].sets[0];
      expect(s).toMatchObject({ source: 'apple_health', completed: true, weightKg: null, durationSeconds: 1930, distanceMeters: 5000, energyKcal: 410 });
      expect(s.externalId).toMatch(/^apple-/);
      expect(w.exercises[1].prWeightKg).toBeNull();
    });

    it("finishing the workout keeps Apple's measurements", async () => {
      const { w, setId } = await withAppleSet();
      const s = w.exercises[1].sets[0];
      expect((await saveSet(s, { completed: true })).statusCode).toBe(200);
      const row = sqlite.prepare('SELECT reps, weight_kg, duration_seconds, distance_meters, energy_kcal, source, external_id, completed FROM sets WHERE id = ?').get(setId);
      expect(row).toMatchObject({ reps: 32, weight_kg: null, duration_seconds: 1930, distance_meters: 5000, energy_kcal: 410, source: 'apple_health', completed: 1 });
    });

    it('never becomes a weight in last-performance (what a swap pre-fills from)', async () => {
      await withAppleSet();
      const res = await app.inject({ method: 'GET', url: `/exercises/${ex.treadmill}/last-performance?excludeWorkoutId=0` });
      expect(res.statusCode).toBe(200);
      const sets: { reps: number; weightKg: number | null }[] = res.json().sets;
      expect(sets.length).toBeGreaterThan(0);
      expect(sets.every((s) => s.weightKg === null)).toBe(true);
    });
  });
});

describe('POST /import/obsidian', () => {
  const post = (text: string) =>
    app.inject({ method: 'POST', url: '/import/obsidian', headers: { 'content-type': 'text/plain' }, payload: text });

  const BLOCK = `Push Day 2024-03-05
LogFlow Bench Press
8 reps x 95 lbs
3 sets x 8 reps x 135 lbs
2 reps in reserve
LogFlow Treadmill Walk
48 mins
4.45 mi`;

  it('imports a block, reusing existing exercises, readable through GET /workouts/:id', async () => {
    const res = await post(BLOCK);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ workoutsCreated: 1, workoutsSkipped: 0 });
    const row = sqlite.prepare("SELECT id FROM workouts WHERE date = '2024-03-05'").get() as { id: number };
    const w = await getWorkout(row.id);
    expect(names(w)).toEqual([EXERCISES.bench, EXERCISES.treadmill]);
    expect(w.exercises[0].exerciseId).toBe(ex.bench);
    expect(w.exercises[0].sets).toHaveLength(4);
    expect(w.exercises[0].sets[1].weightKg).toBeCloseTo(61.23, 1);
  });

  it('imports two warm-ups, a top set and merged cardio as real sets (not phantom exercises)', async () => {
    const res = await post(`Pull Day 2024-03-06
LogFlow Bench Press
10 reps x 45 lbs
8 reps x 95 lbs
3 sets x 8 reps x 135 lbs
1 reps x 185 lbs
LogFlow Treadmill Walk
48 mins
4.45 mi`);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ workoutsCreated: 1, setsCreated: 7 });
    const row = sqlite.prepare("SELECT id FROM workouts WHERE date = '2024-03-06'").get() as { id: number };
    const w = await getWorkout(row.id);
    expect(names(w)).toEqual([EXERCISES.bench, EXERCISES.treadmill]);
    expect(w.exercises[0].sets).toHaveLength(6);
    expect(w.exercises[1].sets).toHaveLength(1);
    expect(w.exercises[1].sets[0].durationSeconds).toBe(48 * 60);
    expect(w.exercises[1].sets[0].distanceMeters).toBeGreaterThan(7000);
  });

  it('a second import of the same date is skipped', async () => {
    const res = await post(BLOCK);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ workoutsCreated: 0, workoutsSkipped: 1, setsCreated: 0 });
  });

  it('a block with no date is a 400 and writes nothing', async () => {
    const before = (sqlite.prepare('SELECT COUNT(*) c FROM workouts').get() as { c: number }).c;
    const res = await post('Push Day\nLogFlow Bench Press\n3 sets x 8 reps x 135 lbs');
    expect(res.statusCode).toBe(400);
    expect((sqlite.prepare('SELECT COUNT(*) c FROM workouts').get() as { c: number }).c).toBe(before);
  });
});
