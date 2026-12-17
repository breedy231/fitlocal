import { describe, expect, it } from 'vitest';
import type { LogExercise, SetData } from './log-types';
import { isNewPR, nextSupersetPartner, planRest, SUPERSET_REST_SECONDS } from './rest-plan';
import { newLocalExercise } from './exercise-ops';
import { lbsToKg } from './weight-units';

const set = (id: number, over: Partial<SetData> = {}): SetData => ({
  id, workoutExerciseId: 1, reps: 8, weightKg: lbsToKg(135), isWarmup: false, rpe: null, multiplier: 1,
  durationSeconds: null, distanceMeters: null, resistance: null, completed: false, ...over,
});
const exercise = (id: number, name: string, sets: SetData[], over: Partial<LogExercise> = {}): LogExercise => ({
  id, exerciseId: id * 10, exercise: { id: id * 10, name }, sets, restSeconds: 90, ...over,
});
const done = { completed: true };

describe('isNewPR', () => {
  it('a working set heavier than the all-time best is a PR', () => {
    expect(isNewPR({ isWarmup: false, weightKg: 62.5 }, 60)).toBe(true);
  });
  it('equal or lighter is not', () => {
    expect(isNewPR({ isWarmup: false, weightKg: 60 }, 60)).toBe(false);
    expect(isNewPR({ isWarmup: false, weightKg: 50 }, 60)).toBe(false);
  });
  it('warm-up sets never count', () => {
    expect(isNewPR({ isWarmup: true, weightKg: 100 }, 60)).toBe(false);
    expect(isNewPR({ isWarmup: 1, weightKg: 100 }, 60)).toBe(false);
  });
  it('no recorded best (first time, cardio, swapped or added this session) never triggers one', () => {
    expect(isNewPR({ isWarmup: false, weightKg: 100 }, null)).toBe(false);
    expect(isNewPR({ isWarmup: false, weightKg: 100 }, undefined)).toBe(false);
  });
  it('a set with no weight (cardio, bodyweight) is never a PR', () => {
    expect(isNewPR({ isWarmup: false, weightKg: null }, 0)).toBe(false);
    expect(isNewPR({ isWarmup: false, weightKg: 0 }, -1)).toBe(false);
  });
  it('an assisted (negative) set is a PR when it has less help than the best', () => {
    expect(isNewPR({ isWarmup: false, weightKg: -9 }, -14)).toBe(true);
    expect(isNewPR({ isWarmup: false, weightKg: -14 }, -9)).toBe(false);
    expect(isNewPR({ isWarmup: false, weightKg: -9 }, -9)).toBe(false);
  });
  it('a loaded set beats an assisted best, but an assisted set never beats a loaded one', () => {
    expect(isNewPR({ isWarmup: false, weightKg: 5 }, -9)).toBe(true);
    expect(isNewPR({ isWarmup: false, weightKg: -9 }, 5)).toBe(false);
  });
  it('an assisted warm-up is never a PR', () => {
    expect(isNewPR({ isWarmup: true, weightKg: -9 }, -14)).toBe(false);
  });
  it('an assisted set with no recorded best is not a PR', () => {
    expect(isNewPR({ isWarmup: false, weightKg: -9 }, null)).toBe(false);
  });
});

describe('planRest', () => {
  it('between sets: the exercise rest time and a label naming the next set', () => {
    const ex = exercise(1, 'Bench Press', [set(1, done), set(2, { reps: 6 }), set(3)]);
    expect(planRest(ex, [ex])).toEqual({ seconds: 90, label: 'Bench Press — Set 2: 6 reps × 135 lbs' });
  });

  it('the next set is the first unticked one, even if an earlier set was skipped', () => {
    const ex = exercise(1, 'Bench Press', [set(1), set(2, done)]);
    expect(planRest(ex, [ex])?.label).toBe('Bench Press — Set 1: 8 reps × 135 lbs');
  });

  it('after the last set: the label names the next unfinished exercise and its first unticked set', () => {
    const a = exercise(1, 'Bench Press', [set(1, done)]);
    const b = exercise(2, 'Row', [set(2, done), set(3, { reps: 10, weightKg: lbsToKg(100) })]);
    expect(planRest(a, [a, b])).toEqual({ seconds: 90, label: 'Row: 10 reps × 100 lbs' });
  });

  it('skips finished exercises when looking for the next one', () => {
    const a = exercise(1, 'A', [set(1, done)]);
    const b = exercise(2, 'B', [set(2, done)]);
    const c = exercise(3, 'C', [set(3)]);
    expect(planRest(a, [a, b, c])?.label).toBe('C: 8 reps × 135 lbs');
  });

  it('never names a stretch or foam-roll move as the next exercise', () => {
    const a = exercise(1, 'Bench Press', [set(1, done)]);
    const roll = exercise(2, 'Foam Roll Lats', [set(2)]);
    const row = exercise(3, 'Row', [set(3)]);
    expect(planRest(a, [a, roll, row])?.label).toBe('Row: 8 reps × 135 lbs');
  });

  it('no timer when only mobility moves are left unfinished', () => {
    const a = exercise(1, 'Bench Press', [set(1, done)]);
    const roll = exercise(2, 'Foam Roll Lats', [set(2)]);
    expect(planRest(a, [roll, a])).toBeNull();
  });

  it('no timer after the last set of the whole workout', () => {
    const a = exercise(1, 'A', [set(1, done)]);
    const b = exercise(2, 'B', [set(2, done)]);
    expect(planRest(a, [a, b])).toBeNull();
  });

  it('supersets always rest 30s, whatever the exercise rest time is', () => {
    const ex = exercise(1, 'Curl', [set(1, done), set(2)], { supersetGroup: 1, restSeconds: 180 });
    expect(planRest(ex, [ex])?.seconds).toBe(SUPERSET_REST_SECONDS);
  });

  it('a rest time of 0 disables the timer; a missing one defaults to 60s', () => {
    const off = exercise(1, 'A', [set(1, done), set(2)], { restSeconds: 0 });
    expect(planRest(off, [off])).toBeNull();
    const unset = exercise(1, 'A', [set(1, done), set(2)], { restSeconds: undefined });
    expect(planRest(unset, [unset])?.seconds).toBe(60);
  });

  it('labels a set with no reps or weight as "? reps × 0 lbs"', () => {
    const ex = exercise(1, 'Plank', [set(1, done), set(2, { reps: null, weightKg: null })]);
    expect(planRest(ex, [ex])?.label).toBe('Plank — Set 2: ? reps × 0 lbs');
  });
});

describe('nextSupersetPartner', () => {
  const a = { id: 1, supersetGroup: 1 };
  const b = { id: 2, supersetGroup: 1 };
  const c = { id: 3, supersetGroup: null };
  const d = { id: 4, supersetGroup: 2 };

  it('cycles to the next partner and wraps around', () => {
    expect(nextSupersetPartner(a, [a, c, b])).toBe(b);
    expect(nextSupersetPartner(b, [a, c, b])).toBe(a);
  });
  it('none for an exercise outside a superset, or alone in its group', () => {
    expect(nextSupersetPartner(c, [a, b, c])).toBeNull();
    expect(nextSupersetPartner(d, [a, b, d])).toBeNull();
  });
});

describe('planRest on a swapped-in or added exercise', () => {
  const entry = (rest: number | null, supersetGroup: number | null = null) =>
    newLocalExercise({ id: 1, sets: [set(1, done), set(2)] }, 10, 'Chest Fly', supersetGroup, [], rest);

  it('uses the exercise\'s own rest time', () => {
    const ex = entry(150);
    expect(planRest(ex, [ex])?.seconds).toBe(150);
  });

  it('a rest time of 0 means no timer', () => {
    const ex = entry(0);
    expect(planRest(ex, [ex])).toBeNull();
  });

  it('a superset keeps the short fixed rest', () => {
    const ex = entry(150, 1);
    expect(planRest(ex, [ex])?.seconds).toBe(SUPERSET_REST_SECONDS);
  });
});
