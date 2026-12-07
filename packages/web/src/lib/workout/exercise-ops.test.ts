import { describe, expect, it } from 'vitest';
import type { GeneratedAlternative } from 'fitlocal-shared';
import type { LogExercise, SetData } from './log-types';
import {
  allSetsDone, buildAddRequest, buildAddSetRequest, buildSwapRequest, insertSet, needsCandidateLoad, newLocalExercise,
  sinkCompleted, swapCandidatesPath,
} from './exercise-ops';

const set = (id: number, over: Partial<SetData> = {}): SetData => ({
  id, workoutExerciseId: 1, reps: 8, weightKg: 40, isWarmup: false, rpe: null, multiplier: 1,
  durationSeconds: null, distanceMeters: null, resistance: null, completed: false, ...over,
});

const exercise = (id: number, sets: SetData[], over: Partial<LogExercise> = {}): LogExercise => ({
  id, exerciseId: id * 10, exercise: { id: id * 10, name: `Exercise ${id}` }, sets, ...over,
});

describe('swapCandidatesPath', () => {
  it('excludes every other exercise in the workout, never the one being swapped', () => {
    expect(swapCandidatesPath([{ exerciseId: 1 }, { exerciseId: 2 }, { exerciseId: 3 }], 2))
      .toBe('/generate-workout/replace?exerciseId=2&excludeIds=1,3');
  });

  it('omits excludeIds when it is the only exercise', () => {
    expect(swapCandidatesPath([{ exerciseId: 2 }], 2)).toBe('/generate-workout/replace?exerciseId=2');
  });

  it('after a swap the path is built from the exercises now in the workout', () => {
    // Bench (1) was swapped for Incline (5): Incline's alternatives exclude 2 and 3, and may offer Bench again.
    expect(swapCandidatesPath([{ exerciseId: 5 }, { exerciseId: 2 }, { exerciseId: 3 }], 5))
      .toBe('/generate-workout/replace?exerciseId=5&excludeIds=2,3');
  });
});

describe('needsCandidateLoad', () => {
  const alt = { id: 1, name: 'x' } as GeneratedAlternative;
  it('loads when never fetched (swapped or added mid-workout, #137)', () => expect(needsCandidateLoad(undefined)).toBe(true));
  it('retries an empty or failed result', () => expect(needsCandidateLoad([])).toBe(true));
  it('does not refetch while loading', () => expect(needsCandidateLoad('loading')).toBe(false));
  it('does not refetch when candidates are cached', () => expect(needsCandidateLoad([alt])).toBe(false));
});

describe('buildSwapRequest', () => {
  const old = exercise(4, [set(1, { reps: 8 }), set(2, { reps: 8 }), set(3, { reps: 6 })], { supersetGroup: 2 });

  it('replaces the old exercise in place, keeping position, superset group and set count', () => {
    const body = buildSwapRequest(old, 1, 99, [], 'equipment');
    expect(body).toMatchObject({ exerciseId: 99, displayOrder: 1, supersetGroup: 2, swapReason: 'equipment', replaceWorkoutExerciseId: 4 });
    expect(body.sets).toHaveLength(3);
  });

  it('with no history: the old reps at weight 0, never the old weight', () => {
    expect(buildSwapRequest(old, 0, 99, []).sets).toEqual([{ reps: 8, weightKg: 0 }, { reps: 8, weightKg: 0 }, { reps: 6, weightKg: 0 }]);
  });

  it('with history: last-performance reps and weight per set, old reps where history runs out', () => {
    const body = buildSwapRequest(old, 0, 99, [{ reps: 10, weightKg: 50 }, { reps: 9, weightKg: 50 }]);
    expect(body.sets).toEqual([{ reps: 10, weightKg: 50 }, { reps: 9, weightKg: 50 }, { reps: 6, weightKg: 0 }]);
  });

  it('extra history sets beyond the old set count are ignored', () => {
    const one = exercise(4, [set(1)]);
    expect(buildSwapRequest(one, 0, 99, [{ reps: 10, weightKg: 50 }, { reps: 9, weightKg: 50 }]).sets).toEqual([{ reps: 10, weightKg: 50 }]);
  });

  it('no reason is sent as null', () => {
    expect(buildSwapRequest(old, 0, 99, []).swapReason).toBeNull();
  });

  it('an exercise with no sets swaps to position 0 with no sets', () => {
    const body = buildSwapRequest(exercise(4, []), 3, 99, [{ reps: 10, weightKg: 50 }]);
    expect(body.displayOrder).toBe(0);
    expect(body.sets).toEqual([]);
  });

  it('swapping the same slot twice: the second request replaces the swapped-in exercise', () => {
    const first = newLocalExercise({ id: 50, sets: [set(11), set(12)] }, 99, 'Incline Press', null);
    const body = buildSwapRequest(first, 1, 77, []);
    expect(body).toMatchObject({ exerciseId: 77, displayOrder: 1, replaceWorkoutExerciseId: 50 });
    expect(body.sets).toHaveLength(2);
  });
});

describe('buildAddRequest', () => {
  it('appends after the current exercises with three default sets and nothing to replace', () => {
    const body = buildAddRequest(42, 5);
    expect(body).toEqual({ exerciseId: 42, displayOrder: 5, sets: [{ reps: 10, weightKg: 0 }, { reps: 10, weightKg: 0 }, { reps: 10, weightKg: 0 }] });
    expect('replaceWorkoutExerciseId' in body).toBe(false);
  });

  it('swap then add: the add goes after the swapped slot', () => {
    const exercises = [exercise(1, [set(1)]), exercise(2, [set(2)])];
    exercises[0] = newLocalExercise({ id: 9, sets: [set(3)] }, 99, 'Swapped', null);
    expect(buildAddRequest(42, exercises.length).displayOrder).toBe(2);
  });
});

describe('newLocalExercise', () => {
  it('starts open with every set unticked, whatever the server returned', () => {
    const ex = newLocalExercise({ id: 9, sets: [set(1, { completed: true }), set(2, { completed: undefined as unknown as boolean })] }, 99, 'Chest Fly', 3);
    expect(ex).toMatchObject({ id: 9, exerciseId: 99, exercise: { id: 99, name: 'Chest Fly' }, expanded: true, supersetGroup: 3 });
    expect(ex.sets.map((s) => s.completed)).toEqual([false, false]);
  });

  // There is no PR weight or last performance until the next reload, so a
  // swapped-in or added exercise cannot trigger a PR.
  it('has no PR weight or last performance', () => {
    const ex = newLocalExercise({ id: 9, sets: [] }, 99, 'Chest Fly', null);
    expect(ex.prWeightKg).toBeUndefined();
    expect(ex.lastPerformance).toBeUndefined();
  });

  // The picked exercise's own rest time, same as a reload would give. 0 is
  // "timer off" and must survive; anything unusable falls back to 60.
  it('carries the picked exercise\'s rest time, keeping 0', () => {
    expect(newLocalExercise({ id: 9, sets: [] }, 99, 'Chest Fly', null, [], 150).restSeconds).toBe(150);
    expect(newLocalExercise({ id: 9, sets: [] }, 99, 'Chest Fly', null, [], 0).restSeconds).toBe(0);
  });

  it('falls back to 60s when the rest time is missing or unusable', () => {
    const rest = (r?: number | null) => newLocalExercise({ id: 9, sets: [] }, 99, 'Chest Fly', null, [], r).restSeconds;
    expect(newLocalExercise({ id: 9, sets: [] }, 99, 'Chest Fly', null).restSeconds).toBe(60);
    expect(rest()).toBe(60);
    expect(rest(null)).toBe(60);
    expect(rest(NaN)).toBe(60);
    expect(rest(Infinity)).toBe(60);
    expect(rest(-5)).toBe(60);
    expect(rest('90' as unknown as number)).toBe(60);
  });

  // Without muscle data the post-workout summary could not classify the
  // exercise (and used to throw, see packages/api/src/lib/workout-theme.test.ts).
  it('carries the muscle data of the picked exercise (swap alternative or search result)', () => {
    const ex = newLocalExercise({ id: 9, sets: [] }, 99, 'Chest Fly', null, ['chest', 'shoulders']);
    expect(ex.exercise).toEqual({ id: 99, name: 'Chest Fly', primaryMuscles: ['chest', 'shoulders'] });
  });

  it('unknown muscles (older cached alternative, null from the API) are an empty list, never undefined', () => {
    expect(newLocalExercise({ id: 9, sets: [] }, 99, 'Chest Fly', null).exercise.primaryMuscles).toEqual([]);
    expect(newLocalExercise({ id: 9, sets: [] }, 99, 'Chest Fly', null, null).exercise.primaryMuscles).toEqual([]);
    expect(newLocalExercise({ id: 9, sets: [] }, 99, 'Chest Fly', null, '["chest"]' as unknown as string[]).exercise.primaryMuscles).toEqual([]);
  });
});

describe('buildAddSetRequest', () => {
  it('a working set copies the last set', () => {
    expect(buildAddSetRequest(exercise(1, [set(1, { reps: 8, weightKg: 40 }), set(2, { reps: 6, weightKg: 45 })]), false))
      .toEqual({ workoutExerciseId: 1, reps: 6, weightKg: 45, isWarmup: false });
  });

  it('a warm-up is half the last weight and at most 8 reps', () => {
    expect(buildAddSetRequest(exercise(1, [set(1, { reps: 12, weightKg: 45.5 })]), true))
      .toEqual({ workoutExerciseId: 1, reps: 8, weightKg: 22.75, isWarmup: true });
    expect(buildAddSetRequest(exercise(1, [set(1, { reps: 5, weightKg: 100 })]), true).reps).toBe(5);
  });

  it('with no sets yet: 10 reps at 0 (8 for a warm-up)', () => {
    expect(buildAddSetRequest(exercise(1, []), false)).toMatchObject({ reps: 10, weightKg: 0 });
    expect(buildAddSetRequest(exercise(1, []), true)).toMatchObject({ reps: 8, weightKg: 0 });
  });
});

describe('insertSet', () => {
  const w = (id: number, isWarmup = false) => ({ id, isWarmup });
  it('a working set goes last', () => {
    expect(insertSet([w(1, true), w(2)], w(3), false).map((s) => s.id)).toEqual([1, 2, 3]);
  });
  it('a warm-up goes after existing warm-ups and before the first working set', () => {
    expect(insertSet([w(1, true), w(2), w(3)], w(4, true), true).map((s) => s.id)).toEqual([1, 4, 2, 3]);
  });
  it('a warm-up goes last when there are no working sets', () => {
    expect(insertSet([w(1, true)], w(2, true), true).map((s) => s.id)).toEqual([1, 2]);
    expect(insertSet([], w(1, true), true).map((s) => s.id)).toEqual([1]);
  });
  it('returns a new array', () => {
    const sets = [w(1)];
    expect(insertSet(sets, w(2), false)).not.toBe(sets);
  });
});

describe('allSetsDone / sinkCompleted', () => {
  const done = (id: number) => exercise(id, [set(id, { completed: true })]);
  const open = (id: number) => exercise(id, [set(id, { completed: true }), set(id + 100)]);

  it('all sets ticked means done; one unticked means not', () => {
    expect(allSetsDone(done(1))).toBe(true);
    expect(allSetsDone(open(1))).toBe(false);
  });

  it('an exercise with no sets counts as done', () => {
    expect(allSetsDone(exercise(1, []))).toBe(true);
  });

  it('finished exercises sink below unfinished ones, order kept within each group', () => {
    expect(sinkCompleted([done(1), open(2), done(3), open(4)]).map((e) => e.id)).toEqual([2, 4, 1, 3]);
  });

  it('mobility moves keep their slots and never move the lifts around them', () => {
    const roll = (id: number, completed: boolean) => exercise(id, [set(id, { completed })], { exercise: { id, name: 'Foam Roll Lats' } });
    // Lifts sink as before; the finished roll at index 0 and the open roll at index 3 stay put.
    const list = [roll(1, true), done(2), open(3), roll(4, false), open(5)];
    expect(sinkCompleted(list).map((e) => e.id)).toEqual([1, 3, 5, 4, 2]);
  });

  it('a freshly swapped-in or added exercise (unticked sets) stays above finished ones', () => {
    const swapped = newLocalExercise({ id: 9, sets: [set(50)] }, 99, 'Swapped', null);
    expect(sinkCompleted([done(1), swapped, done(3)]).map((e) => e.id)).toEqual([9, 1, 3]);
  });
});
