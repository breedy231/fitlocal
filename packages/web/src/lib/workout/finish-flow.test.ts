import { describe, expect, it, vi } from 'vitest';
import { completeAndFinish, deleteSet, removeUnfinished, type FinishDeps } from './finish-flow';
import type { LogExercise, LogWorkout, SetData } from './log-types';
import { planFinish } from './unfinished-sets';
import { isCardioExercise } from './workout-summary';
import { isMobilityExercise } from './mobility-groups';

const set = (id: number, completed = false): SetData => ({
  id, workoutExerciseId: 1, reps: 8, weightKg: 40, isWarmup: false, rpe: null, multiplier: 1,
  durationSeconds: null, distanceMeters: null, resistance: null, completed,
});
const exercise = (id: number, name: string, sets: SetData[]): LogExercise => ({ id, exerciseId: id * 10, exercise: { id: id * 10, name }, sets });
const workoutOf = (exercises: LogExercise[], notes?: string): LogWorkout => ({ id: 7, date: '2026-01-02', notes, exercises });
const plan = (w: LogWorkout) => planFinish(w.exercises.map((ex) => ({ id: ex.id, isCardio: isCardioExercise(ex), isMobility: isMobilityExercise(ex), sets: ex.sets })));

function deps(failOn?: (path: string) => boolean, dirtyIds: number[] = []) {
  const calls: string[] = [];
  const forgotten: number[] = [];
  const errors: string[] = [];
  const d: FinishDeps = {
    request: vi.fn(async (path: string, init: { method: string; body?: string }) => {
      calls.push(`${init.method} ${path}`);
      if (failOn?.(path)) throw new Error('boom');
    }),
    saveSet: vi.fn(async (s: SetData) => {
      calls.push(`SAVE ${s.id} completed=${s.completed}`);
      if (failOn?.(`/sets/${s.id}`)) throw new Error('boom');
    }),
    markDirty: vi.fn(),
    isDirty: (s) => dirtyIds.includes(s.id),
    forgetSet: (id) => { forgotten.push(id); },
    toastError: (m) => { errors.push(m); },
  };
  return { d, calls, forgotten, errors };
}

describe('deleteSet', () => {
  it('deletes on the server, then locally, and drops the dirty mark', async () => {
    const ex = exercise(1, 'Bench Press', [set(1), set(2)]);
    const { d, calls, forgotten } = deps();
    expect(await deleteSet(ex, 2, d)).toBe(true);
    expect(calls).toEqual(['DELETE /sets/2']);
    expect(ex.sets.map((s) => s.id)).toEqual([1]);
    expect(forgotten).toEqual([2]);
  });

  it('a failed delete changes nothing locally and says so', async () => {
    const ex = exercise(1, 'Bench Press', [set(1), set(2)]);
    const { d, forgotten, errors } = deps(() => true);
    expect(await deleteSet(ex, 2, d)).toBe(false);
    expect(ex.sets).toHaveLength(2);
    expect(forgotten).toEqual([]);
    expect(errors).toEqual(['Failed to delete set']);
  });
});

describe('removeUnfinished', () => {
  it('removes whole exercises with nothing done, and only the unticked sets of the rest', async () => {
    const w = workoutOf([
      exercise(1, 'Bench Press', [set(1, true), set(2), set(3)]),
      exercise(2, 'Row', [set(4), set(5)]),
      exercise(3, 'Curl', [set(6, true)]),
    ]);
    const { d, calls, forgotten } = deps();
    expect(await removeUnfinished(w, plan(w), d)).toBe(true);
    expect(calls).toEqual(['DELETE /workout-exercises/2', 'DELETE /sets/2', 'DELETE /sets/3']);
    expect(w.exercises.map((e) => [e.id, e.sets.map((s) => s.id)])).toEqual([[1, [1]], [3, [6]]]);
    expect(forgotten.sort()).toEqual([2, 3, 4, 5]);
  });

  it('never deletes cardio sets, ticked or not', async () => {
    const w = workoutOf([exercise(1, 'Bench Press', [set(1, true)]), exercise(2, 'Treadmill', [set(2)])]);
    const { d, calls } = deps();
    expect(await removeUnfinished(w, plan(w), d)).toBe(true);
    expect(calls).toEqual([]);
    expect(w.exercises).toHaveLength(2);
  });

  it('covers exercises swapped in or added mid-workout like any other', async () => {
    const w = workoutOf([exercise(1, 'Bench Press', [set(1, true)]), exercise(9, 'Chest Fly', [set(20), set(21), set(22)])]);
    const { d, calls } = deps();
    await removeUnfinished(w, plan(w), d);
    expect(calls).toEqual(['DELETE /workout-exercises/9']);
    expect(w.exercises.map((e) => e.id)).toEqual([1]);
  });

  it('stops at a failed exercise delete: that exercise stays, later ones are untouched', async () => {
    const w = workoutOf([exercise(1, 'A Press', [set(1)]), exercise(2, 'B Row', [set(2)]), exercise(3, 'C Curl', [set(3, true), set(4)])]);
    const { d, calls, errors } = deps((p) => p === '/workout-exercises/2');
    expect(await removeUnfinished(w, plan(w), d)).toBe(false);
    expect(calls).toEqual(['DELETE /workout-exercises/1', 'DELETE /workout-exercises/2']);
    expect(w.exercises.map((e) => e.id)).toEqual([2, 3]);
    expect(w.exercises[1].sets).toHaveLength(2);
    expect(errors).toEqual(['Failed to remove unfinished exercise']);
  });

  it('stops at a failed set delete', async () => {
    const w = workoutOf([exercise(1, 'Bench Press', [set(1, true), set(2), set(3)])]);
    const { d, calls } = deps((p) => p === '/sets/2');
    expect(await removeUnfinished(w, plan(w), d)).toBe(false);
    expect(calls).toEqual(['DELETE /sets/2']);
    expect(w.exercises[0].sets).toHaveLength(3);
  });

  it('an empty plan returns true and sends nothing', async () => {
    const w = workoutOf([exercise(1, 'Bench Press', [set(1, true), set(2)])]);
    const { d, calls } = deps();
    expect(await removeUnfinished(w, planFinish([]), d)).toBe(true);
    expect(calls).toEqual([]);
    expect(w.exercises[0].sets).toHaveLength(2);
  });

  it('skips a set id that is no longer in the local workout', async () => {
    const w = workoutOf([exercise(1, 'Bench Press', [set(1, true)])]);
    const { d, calls } = deps();
    expect(await removeUnfinished(w, { ...planFinish([]), removeSetIds: [99] }, d)).toBe(true);
    expect(calls).toEqual([]);
    expect(w.exercises[0].sets.map((s) => s.id)).toEqual([1]);
  });

  it('still sends the DELETE for an exercise that is missing locally', async () => {
    const w = workoutOf([exercise(1, 'Bench Press', [set(1, true)])]);
    const { d, calls, forgotten } = deps();
    expect(await removeUnfinished(w, { ...planFinish([]), removeExerciseIds: [99] }, d)).toBe(true);
    expect(calls).toEqual(['DELETE /workout-exercises/99']);
    expect(w.exercises.map((e) => e.id)).toEqual([1]);
    expect(forgotten).toEqual([]);
  });

  it('sends exercise deletes before set deletes even when the partly done exercise comes first', async () => {
    const w = workoutOf([exercise(1, 'Bench Press', [set(1, true), set(2)]), exercise(2, 'Row', [set(3), set(4)])]);
    const { d, calls } = deps();
    expect(await removeUnfinished(w, plan(w), d)).toBe(true);
    expect(calls).toEqual(['DELETE /workout-exercises/2', 'DELETE /sets/2']);
  });
});

describe('completeAndFinish', () => {
  const now = () => '2026-01-02T18:00:00.000Z';

  it('marks every set completed and saves each one before stamping the workout (#73)', async () => {
    const w = workoutOf([exercise(1, 'Bench Press', [set(1, true), set(2)]), exercise(2, 'Treadmill', [set(3)])]);
    const { d, calls } = deps(undefined, [1, 2, 3]);
    await completeAndFinish(w, d, now);
    expect(calls).toEqual(['SAVE 1 completed=true', 'SAVE 2 completed=true', 'SAVE 3 completed=true', 'PUT /workouts/7']);
    expect(w.exercises.flatMap((e) => e.sets).every((s) => s.completed)).toBe(true);
    expect(d.markDirty).toHaveBeenCalledTimes(3);
    expect(d.request).toHaveBeenCalledWith('/workouts/7', { method: 'PUT', body: JSON.stringify({ notes: 'Completed', endedAt: now() }) });
  });

  it('sends only {completed: true} for sets with no local edits, so stale local values cannot overwrite Apple Watch data', async () => {
    // The Watch enriched set 3 on the server (reps = minutes, distance) after
    // this page loaded: the local copy still holds the planned reps and no distance.
    const cardio = { ...set(3), reps: 1, weightKg: null, distanceMeters: null };
    const w = workoutOf([exercise(1, 'Bench Press', [set(1, true), set(2)]), exercise(2, 'Treadmill', [cardio])]);
    const { d, calls } = deps(undefined, [2]);
    await completeAndFinish(w, d, now);
    expect(calls).toEqual(['PATCH /sets/1', 'SAVE 2 completed=true', 'PATCH /sets/3', 'PUT /workouts/7']);
    expect(d.request).toHaveBeenCalledWith('/sets/3', { method: 'PATCH', body: JSON.stringify({ completed: true }) });
    expect(d.request).toHaveBeenCalledWith('/sets/1', { method: 'PATCH', body: JSON.stringify({ completed: true }) });
    expect(d.saveSet).toHaveBeenCalledTimes(1);
    expect(d.markDirty).toHaveBeenCalledTimes(1);
    expect(w.exercises.flatMap((e) => e.sets).every((s) => s.completed)).toBe(true);
  });

  it('leaves unticked stretch sets as they are; ticked ones are still saved', async () => {
    const w = workoutOf([
      exercise(1, 'Bench Press', [set(1)]),
      exercise(2, 'Hamstring Stretch', [set(2, true), set(3), set(4)]),
      exercise(3, 'Foam Roll Lats', [set(5)]),
    ]);
    const { d, calls } = deps(undefined, [1, 2, 3, 4, 5]);
    await completeAndFinish(w, d, now);
    expect(calls).toEqual(['SAVE 1 completed=true', 'SAVE 2 completed=true', 'PUT /workouts/7']);
    expect(w.exercises[1].sets.map((s) => s.completed)).toEqual([true, false, false]);
    expect(w.exercises[2].sets[0].completed).toBe(false);
    expect(d.markDirty).toHaveBeenCalledTimes(2);
  });

  it('a workout of only unticked stretches just stamps the workout', async () => {
    const w = workoutOf([exercise(1, 'Cat-Cow Stretch', [set(1), set(2)])]);
    const { d, calls } = deps();
    await completeAndFinish(w, d, now);
    expect(calls).toEqual(['PUT /workouts/7']);
  });

  it('includes sets of exercises swapped in or added mid-workout', async () => {
    const w = workoutOf([exercise(9, 'Chest Fly', [set(20), set(21), set(22)])]);
    const { d } = deps();
    await completeAndFinish(w, d, now);
    expect(w.exercises[0].sets.map((s) => s.completed)).toEqual([true, true, true]);
  });

  it('keeps existing notes ("push day" drives the PPL rotation)', async () => {
    const w = workoutOf([], 'push day');
    const { d } = deps();
    await completeAndFinish(w, d, now);
    expect(d.request).toHaveBeenCalledWith('/workouts/7', { method: 'PUT', body: JSON.stringify({ notes: 'push day', endedAt: now() }) });
  });

  it('a failed set save rejects and the workout is not stamped finished', async () => {
    const w = workoutOf([exercise(1, 'Bench Press', [set(1), set(2)])]);
    const { d, calls } = deps((p) => p === '/sets/2', [1, 2]);
    await expect(completeAndFinish(w, d, now)).rejects.toThrow('boom');
    expect(calls).toEqual(['SAVE 1 completed=true', 'SAVE 2 completed=true']);
  });

  it('a failed final PUT rejects after every set saved, and nothing is rolled back', async () => {
    const w = workoutOf([exercise(1, 'Bench Press', [set(1), set(2)])]);
    const { d, calls } = deps((p) => p === '/workouts/7', [1, 2]);
    await expect(completeAndFinish(w, d, now)).rejects.toThrow('boom');
    expect(calls).toEqual(['SAVE 1 completed=true', 'SAVE 2 completed=true', 'PUT /workouts/7']);
    expect(w.exercises[0].sets.every((s) => s.completed)).toBe(true);
  });

  it('a failed completed-only write also rejects before the workout is stamped', async () => {
    const w = workoutOf([exercise(1, 'Bench Press', [set(1), set(2)])]);
    const { d, calls } = deps((p) => p === '/sets/2');
    await expect(completeAndFinish(w, d, now)).rejects.toThrow('boom');
    expect(calls).toEqual(['PATCH /sets/1', 'PATCH /sets/2']);
  });

  it('sends empty-string notes as "Completed"', async () => {
    const w = workoutOf([], '');
    const { d } = deps();
    await completeAndFinish(w, d, now);
    expect(d.request).toHaveBeenCalledWith('/workouts/7', { method: 'PUT', body: JSON.stringify({ notes: 'Completed', endedAt: now() }) });
  });

  it('defaults endedAt to the current time as an ISO string', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-03-04T05:06:07.000Z'));
      const w = workoutOf([]);
      const { d } = deps();
      await completeAndFinish(w, d);
      expect(d.request).toHaveBeenCalledWith('/workouts/7', { method: 'PUT', body: JSON.stringify({ notes: 'Completed', endedAt: '2026-03-04T05:06:07.000Z' }) });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a workout with no exercises sends exactly one request, the PUT', async () => {
    const w = workoutOf([]);
    const { d, calls } = deps();
    await completeAndFinish(w, d, now);
    expect(calls).toEqual(['PUT /workouts/7']);
    expect(d.saveSet).not.toHaveBeenCalled();
  });
});

describe('Remove path: removeUnfinished then completeAndFinish', () => {
  it('deletes only the lift\'s unticked sets and leaves unticked stretches in place', async () => {
    const w = workoutOf([
      exercise(1, 'Bench Press', [set(1, true), set(2)]),
      exercise(2, 'Quad Stretch', [set(3), set(4)]),
    ]);
    const { d, calls } = deps(undefined, [1, 2, 3, 4, 5]);
    expect(await removeUnfinished(w, plan(w), d)).toBe(true);
    await completeAndFinish(w, d, () => '2026-01-02T18:00:00.000Z');
    expect(calls).toEqual(['DELETE /sets/2', 'SAVE 1 completed=true', 'PUT /workouts/7']);
    expect(w.exercises.map((e) => e.sets.map((s) => s.id))).toEqual([[1], [3, 4]]);
  });

  it('deletes the unfinished, saves what is left (ticking cardio), then stamps the workout', async () => {
    const w = workoutOf([
      exercise(1, 'Bench Press', [set(1, true), set(2)]),
      exercise(2, 'Row', [set(3), set(4)]),
      exercise(3, 'Treadmill', [set(5)]),
    ]);
    const { d, calls } = deps(undefined, [1, 2, 3, 4, 5]);
    expect(await removeUnfinished(w, plan(w), d)).toBe(true);
    await completeAndFinish(w, d, () => '2026-01-02T18:00:00.000Z');
    expect(calls).toEqual([
      'DELETE /workout-exercises/2',
      'DELETE /sets/2',
      'SAVE 1 completed=true',
      'SAVE 5 completed=true',
      'PUT /workouts/7',
    ]);
  });
});
