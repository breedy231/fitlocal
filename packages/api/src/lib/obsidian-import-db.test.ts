import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { milesToMeters } from 'fitlocal-shared';
import { importObsidianWorkout } from './obsidian-import-db.js';
import { createTestDb } from './test-helpers.js';
import * as schema from '../schema/index.js';

// A workout block exercising every path: a warmup single-line set, a working
// line with weight + RIR, and a cardio exercise (minutes + miles).
const BLOCK = `Push Day 2026-06-20
Bench Press
8 reps x 95 lbs
3 sets x 8 reps x 135 lbs
2 reps in reserve
Treadmill
48 mins
4.45 mi`;

function setsForDate(t: ReturnType<typeof createTestDb>, date: string) {
  const workout = t.db.select().from(schema.workouts).where(eq(schema.workouts.date, date)).get()!;
  const wes = t.db
    .select()
    .from(schema.workoutExercises)
    .where(eq(schema.workoutExercises.workoutId, workout.id))
    .all();
  return { workout, wes };
}

describe('importObsidianWorkout', () => {
  it('converts lbs to kg at the boundary', () => {
    const t = createTestDb();
    const res = importObsidianWorkout(t.db, BLOCK);
    expect(res.workoutsCreated).toBe(1);

    const allSets = t.db.select().from(schema.sets).all();
    const working = allSets.filter((s) => s.reps === 8 && !s.isWarmup);
    expect(working).toHaveLength(3);
    // 135 lbs * 0.453592
    for (const s of working) {
      expect(s.weightKg).toBeCloseTo(61.23492, 4);
    }
    t.cleanup();
  });

  it('saves every imported set as completed (an import records work that was done)', () => {
    const t = createTestDb();
    importObsidianWorkout(t.db, BLOCK);
    const allSets = t.db.select().from(schema.sets).all();
    expect(allSets.length).toBeGreaterThan(0);
    expect(allSets.every((s) => s.completed === true)).toBe(true);
    t.cleanup();
  });

  it('maps a cardio set: minutes → seconds and miles → meters', () => {
    const t = createTestDb();
    importObsidianWorkout(t.db, BLOCK);

    const allSets = t.db.select().from(schema.sets).all();
    const cardio = allSets.filter((s) => s.durationSeconds !== null || s.distanceMeters !== null);
    // minutes + miles of one session are ONE set
    expect(cardio).toHaveLength(1);
    const durationSet = cardio[0];
    expect(durationSet.durationSeconds).toBe(48 * 60); // 2880
    expect(durationSet.distanceMeters).toBeCloseTo(milesToMeters(4.45), 2);
    // cardio sets carry no weight/reps
    expect(durationSet.weightKg).toBeNull();
    t.cleanup();
  });

  it('flags the warmup set and applies RIR only to working sets', () => {
    const t = createTestDb();
    importObsidianWorkout(t.db, BLOCK);

    const allSets = t.db.select().from(schema.sets).all();
    const warmups = allSets.filter((s) => s.isWarmup);
    expect(warmups).toHaveLength(1);
    expect(warmups[0].reps).toBe(8);
    expect(warmups[0].weightKg).toBeCloseTo(95 * 0.453592, 4);
    expect(warmups[0].rpe).toBeNull(); // RIR does not apply to warmups

    // "2 reps in reserve" is stored the way the rest of the app reads it: rpe = 10 - RIR.
    const rirSets = allSets.filter((s) => s.rpe === 8);
    expect(rirSets).toHaveLength(3); // the 3 working sets
    t.cleanup();
  });

  describe('RIR is stored as rpe = 10 - RIR', () => {
    const rpesOf = (t: ReturnType<typeof createTestDb>) =>
      t.db.select().from(schema.sets).all().map((s) => s.rpe);

    it('"0 reps in reserve" stores 10', () => {
      const t = createTestDb();
      importObsidianWorkout(t.db, 'Day 2026-06-23\nBench Press\n2 sets x 5 reps x 135 lbs\n0 reps in reserve');
      expect(rpesOf(t)).toEqual([10, 10]);
      t.cleanup();
    });

    it('an absurd "12 RIR" stores 0, never a negative', () => {
      const t = createTestDb();
      importObsidianWorkout(t.db, 'Day 2026-06-24\nBench Press\n2 sets x 5 reps x 135 lbs\n12 RIR');
      expect(rpesOf(t)).toEqual([0, 0]);
      t.cleanup();
    });

    it('a set with no effort line stores null', () => {
      const t = createTestDb();
      importObsidianWorkout(t.db, 'Day 2026-06-25\nBench Press\n3 sets x 8 reps x 135 lbs');
      expect(rpesOf(t)).toEqual([null, null, null]);
      t.cleanup();
    });
  });

  it('maps notes and records the right counts', () => {
    const t = createTestDb();
    const res = importObsidianWorkout(t.db, BLOCK);
    expect(res).toEqual({ workoutsCreated: 1, workoutsSkipped: 0, setsCreated: 5 });

    const { workout } = setsForDate(t, '2026-06-20');
    expect(workout.notes).toBe('Push Day 2026-06-20');
    t.cleanup();
  });

  it('is idempotent: re-importing the same date is skipped and writes nothing', () => {
    const t = createTestDb();
    importObsidianWorkout(t.db, BLOCK);
    const setsAfterFirst = t.db.select().from(schema.sets).all().length;
    const rowsAfterFirst = t.db.select().from(schema.sets).all();

    const res = importObsidianWorkout(t.db, BLOCK);
    expect(res).toEqual({ workoutsCreated: 0, workoutsSkipped: 1, setsCreated: 0 });

    const workouts = t.db.select().from(schema.workouts).all();
    expect(workouts).toHaveLength(1);
    expect(t.db.select().from(schema.sets).all().length).toBe(setsAfterFirst);
    // the existing set rows (including their rpe) are untouched
    expect(t.db.select().from(schema.sets).all()).toEqual(rowsAfterFirst);
    t.cleanup();
  });

  it('throws NO_DATE and writes nothing when the block has no date', () => {
    const t = createTestDb();
    const noDate = `Push Day\nBench Press\n3 sets x 8 reps x 135 lbs`;
    expect(() => importObsidianWorkout(t.db, noDate)).toThrow('NO_DATE');
    expect(t.db.select().from(schema.workouts).all()).toHaveLength(0);
    t.cleanup();
  });

  it('reuses an existing exercise by name instead of duplicating it', () => {
    const t = createTestDb();
    t.seedExercise('Bench Press');
    importObsidianWorkout(t.db, BLOCK);

    const benches = t.db.select().from(schema.exercises).where(eq(schema.exercises.name, 'Bench Press')).all();
    expect(benches).toHaveLength(1);
    t.cleanup();
  });

  describe('cardio minutes in reps', () => {
    const setsOf = (t: ReturnType<typeof createTestDb>) =>
      t.db.select().from(schema.sets).all();

    it('a cardio set gets reps = minutes, next to its duration and distance', () => {
      const t = createTestDb();
      importObsidianWorkout(t.db, BLOCK);
      const cardio = setsOf(t).find((s) => s.durationSeconds === 48 * 60)!;
      expect(cardio.reps).toBe(48);
      expect(cardio.durationSeconds).toBe(2880);
      expect(cardio.distanceMeters).toBeCloseTo(milesToMeters(4.45), 2);
      t.cleanup();
    });

    it('a cardio set under half a minute still counts as 1', () => {
      const t = createTestDb();
      importObsidianWorkout(t.db, 'Day 2026-06-21\nBike\n0.2 mins');
      expect(setsOf(t).map((s) => [s.reps, s.durationSeconds])).toEqual([[1, 12]]);
      t.cleanup();
    });

    it('a timed non-cardio set keeps reps null', () => {
      const t = createTestDb();
      importObsidianWorkout(t.db, 'Day 2026-06-22\nPlank\n2 mins');
      expect(setsOf(t).map((s) => [s.reps, s.durationSeconds])).toEqual([[null, 120]]);
      t.cleanup();
    });
  });
});
