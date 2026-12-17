import { describe, expect, it, vi } from 'vitest';
import { deriveWorkoutType, type WorkoutExercise } from 'fitlocal-shared';
import type { LogExercise, SetData } from './log-types';
import {
  computeSummary, FALLBACK_STRETCHES, groupExercises, isAllComplete, isCardioExercise, loadStretches, workoutMuscles,
} from './workout-summary';
import { newLocalExercise } from './exercise-ops';
import { lbsToKg } from './weight-units';

const set = (id: number, over: Partial<SetData> = {}): SetData => ({
  id, workoutExerciseId: 1, reps: 8, weightKg: lbsToKg(100), isWarmup: false, rpe: null, multiplier: 1,
  durationSeconds: null, distanceMeters: null, resistance: null, completed: false, ...over,
});
const exercise = (id: number, name: string, sets: SetData[], over: Partial<LogExercise> = {}): LogExercise => ({
  id, exerciseId: id * 10, exercise: { id: id * 10, name }, sets, ...over,
});
const done = { completed: true };

describe('isCardioExercise', () => {
  it('classifies by name with the shared cardio pattern', () => {
    expect(isCardioExercise(exercise(1, 'Treadmill Walk', []))).toBe(true);
    expect(isCardioExercise(exercise(1, 'Reverse Crunch', []))).toBe(false);
    expect(isCardioExercise(exercise(1, 'Walking Lunge', []))).toBe(false);
    expect(isCardioExercise({})).toBe(false);
  });
});

describe('isAllComplete', () => {
  it('true once every strength set is ticked', () => {
    expect(isAllComplete([exercise(1, 'Bench Press', [set(1, done)]), exercise(2, 'Row', [set(2, done)])])).toBe(true);
    expect(isAllComplete([exercise(1, 'Bench Press', [set(1, done)]), exercise(2, 'Row', [set(2)])])).toBe(false);
  });

  it('unticked cardio does not block it', () => {
    expect(isAllComplete([exercise(1, 'Bench Press', [set(1, done)]), exercise(2, 'Treadmill', [set(2)])])).toBe(true);
  });

  it('unticked stretches do not block it, and an empty stretch does not either', () => {
    const lift = exercise(1, 'Bench Press', [set(1, done)]);
    expect(isAllComplete([lift, exercise(2, 'Hamstring Stretch', [set(2), set(3)])])).toBe(true);
    expect(isAllComplete([lift, exercise(3, 'Foam Roll Lats', [])])).toBe(true);
  });

  it('stretches alone are never "all done"', () => {
    expect(isAllComplete([exercise(1, 'Hamstring Stretch', [set(1, done)])])).toBe(false);
  });

  it('a lift still unticked blocks it even when the stretches are done', () => {
    expect(isAllComplete([exercise(1, 'Bench Press', [set(1)]), exercise(2, 'Hamstring Stretch', [set(2, done)])])).toBe(false);
  });

  it('a cardio-only or empty workout is never "all done"', () => {
    expect(isAllComplete([exercise(1, 'Treadmill', [set(1, done)])])).toBe(false);
    expect(isAllComplete([])).toBe(false);
  });

  it('a strength exercise with no sets blocks it', () => {
    expect(isAllComplete([exercise(1, 'Bench Press', [set(1, done)]), exercise(2, 'Row', [])])).toBe(false);
  });

  it('a just-added exercise (three unticked sets) makes a finished workout not done again', () => {
    const finished = [exercise(1, 'Bench Press', [set(1, done)])];
    expect(isAllComplete(finished)).toBe(true);
    expect(isAllComplete([...finished, exercise(2, 'Chest Fly', [set(2), set(3), set(4)])])).toBe(false);
  });
});

describe('groupExercises', () => {
  const e = (id: number, supersetGroup: number | null = null) => ({ id, supersetGroup });
  const shape = (groups: ReturnType<typeof groupExercises<{ id: number; supersetGroup: number | null }>>) =>
    groups.map((g) => [g.supersetGroup, g.exercises.map((x) => x.id)]);

  it('exercises outside a superset are one group each, in order', () => {
    expect(shape(groupExercises([e(1), e(2)]))).toEqual([[null, [1]], [null, [2]]]);
  });

  it('superset partners are pulled together at the first partner, even when not adjacent', () => {
    expect(shape(groupExercises([e(1, 1), e(2), e(3, 1), e(4, 2), e(5, 2)]))).toEqual([[1, [1, 3]], [null, [2]], [2, [4, 5]]]);
  });

  it('a superset left with one exercise (partner swapped out or removed) is still its own group', () => {
    expect(shape(groupExercises([e(1, 1), e(2)]))).toEqual([[1, [1]], [null, [2]]]);
  });

  it('a swapped-in exercise that kept the superset group stays with its partner', () => {
    expect(shape(groupExercises([e(9, 1), e(2, 1), e(3)]))).toEqual([[1, [9, 2]], [null, [3]]]);
  });

  it('empty in, empty out', () => expect(groupExercises([])).toEqual([]));
});

describe('computeSummary', () => {
  it('totals sets, volume, PRs and duration', () => {
    const exercises = [
      exercise(1, 'Bench Press', [set(1, { reps: 10, weightKg: lbsToKg(100), isPR: true, rpe: 8 }), set(2, { reps: 8, weightKg: lbsToKg(120), rpe: 9 })]),
      exercise(2, 'Row', [set(3, { reps: 5, weightKg: lbsToKg(50) })]),
    ];
    const s = computeSummary(exercises, 0, 45 * 60000);
    expect(s).toMatchObject({ totalSets: 3, totalVolumeLbs: 1000 + 960 + 250, exerciseCount: 2, durationMin: 45, prCount: 1 });
    expect(s.exercises[0]).toEqual({ name: 'Bench Press', sets: 2, avgWeightLbs: 110, bestSetLbs: 120, bestReps: 8, isPR: true, avgRir: 1.5 });
    expect(s.exercises[1]).toEqual({ name: 'Row', sets: 1, avgWeightLbs: 50, bestSetLbs: 50, bestReps: 5, isPR: false, avgRir: null });
  });

  it('volume and best set use an off-grid typed weight as typed, not snapped to 2.5', () => {
    // 10 × 12 lb is 120 lb of volume; snapped to 12.5 it read as 125.
    const s = computeSummary([exercise(1, 'Lateral Raise', [set(1, { reps: 10, weightKg: lbsToKg(12) }), set(2, { reps: 10, weightKg: lbsToKg(8) })])], 0, 0);
    expect(s.totalVolumeLbs).toBe(200);
    expect(s.exercises[0]).toMatchObject({ bestSetLbs: 12, bestReps: 10, avgWeightLbs: 10 });
  });

  it('an assisted lift (negative weights) adds no volume and reports its least-assisted set as the best', () => {
    const sets = [-30, -25, -25].map((lbs, i) => set(i + 1, { reps: 8, weightKg: lbsToKg(lbs) }));
    const s = computeSummary([exercise(1, 'Assisted Pull-Up', sets)], 0, 0);
    expect(s.totalVolumeLbs).toBe(0);
    expect(s.exercises[0]).toMatchObject({ sets: 3, avgWeightLbs: -27, bestSetLbs: -25, bestReps: 8 });
  });

  it('a loaded set beats an assisted one for best set, and an assisted set never replaces a loaded best', () => {
    const a = computeSummary([exercise(1, 'Pull-Up', [set(1, { reps: 5, weightKg: lbsToKg(-30) }), set(2, { reps: 3, weightKg: lbsToKg(10) })])], 0, 0);
    expect(a.exercises[0]).toMatchObject({ bestSetLbs: 10, bestReps: 3 });
    const b = computeSummary([exercise(1, 'Pull-Up', [set(1, { reps: 3, weightKg: lbsToKg(10) }), set(2, { reps: 5, weightKg: lbsToKg(-30) })])], 0, 0);
    expect(b.exercises[0]).toMatchObject({ bestSetLbs: 10, bestReps: 3 });
    // a loaded set's volume still counts while the assisted set adds 0
    expect(b.totalVolumeLbs).toBe(30);
  });

  it('sets with weight 0 or none never become the best set', () => {
    const s = computeSummary([exercise(1, 'Push-Up', [set(1, { reps: 12, weightKg: 0 }), set(2, { reps: 10, weightKg: null })])], 0, 0);
    expect(s.exercises[0]).toMatchObject({ bestSetLbs: 0, bestReps: 0 });
  });

  it('cardio sets count as sets but add no volume: minutes are never multiplied by a weight', () => {
    const s = computeSummary([exercise(1, 'Treadmill', [set(1, { reps: 45, weightKg: null, distanceMeters: 4000 })])], 0, 0);
    expect(s).toMatchObject({ totalSets: 1, totalVolumeLbs: 0, prCount: 0 });
    expect(s.exercises[0]).toMatchObject({ sets: 1, avgWeightLbs: 0, bestSetLbs: 0, bestReps: 0 });
  });

  it('an Apple-measured cardio set (no weight) adds no volume either', () => {
    const apple = set(1, { reps: 32, weightKg: null, durationSeconds: 1930, distanceMeters: 5000, source: 'apple_health', completed: true });
    expect(computeSummary([exercise(1, 'Running', [apple])], 0, 0).totalVolumeLbs).toBe(0);
  });

  it('a PR exercise counts once however many PR sets it has', () => {
    const s = computeSummary([exercise(1, 'Bench Press', [set(1, { isPR: true }), set(2, { isPR: true })])], 0, 0);
    expect(s.prCount).toBe(1);
  });

  it('an exercise with no sets, and an empty workout', () => {
    expect(computeSummary([exercise(1, 'Bench Press', [])], 0, 0).exercises[0]).toMatchObject({ sets: 0, avgWeightLbs: 0, avgRir: null });
    expect(computeSummary([], 0, 0)).toEqual({ totalSets: 0, totalVolumeLbs: 0, exerciseCount: 0, durationMin: 0, prCount: 0, exercises: [] });
  });
});

describe('workoutMuscles', () => {
  const named = (name: string, primaryMuscles?: unknown) => ({ exercise: { name, primaryMuscles } });

  it('uses the exercises\' own muscle data, de-duplicated', () => {
    expect(workoutMuscles([named('A', ['chest', 'triceps']), named('B', ['chest'])])).toEqual(['chest', 'triceps']);
  });

  it('parses muscle data stored as a JSON string and ignores junk', () => {
    expect(workoutMuscles([named('A', '["back","biceps"]'), named('B', '{bad')])).toEqual(['back', 'biceps']);
  });

  it('with no muscle data, guesses the split from exercise names', () => {
    expect(workoutMuscles([named('Bench Press'), named('Tricep Pushdown')])).toEqual(['chest', 'shoulders', 'triceps']);
    expect(workoutMuscles([named('Barbell Row'), named('Bicep Curl')])).toEqual(['back', 'biceps', 'shoulders']);
    expect(workoutMuscles([named('Back Squat'), named('Leg Press')])).toEqual(['quads', 'hamstrings', 'glutes', 'calves']);
  });

  it('falls back to legs on a tie or when nothing matches', () => {
    expect(workoutMuscles([named('Bench Press'), named('Barbell Row')])).toEqual(['quads', 'hamstrings', 'glutes', 'calves']);
    expect(workoutMuscles([named('Treadmill')])).toEqual(['quads', 'hamstrings', 'glutes', 'calves']);
    expect(workoutMuscles([])).toEqual(['quads', 'hamstrings', 'glutes', 'calves']);
  });
});

describe('loadStretches', () => {
  const stretch = { name: 'Quad Stretch', muscles: ['quads'], duration: 30, instructions: '' };

  it('asks the API for the muscle groups', async () => {
    const get = vi.fn(async () => [stretch]);
    expect(await loadStretches(['quads', 'glutes'], get)).toEqual([stretch]);
    expect(get).toHaveBeenCalledWith('/stretches?muscleGroups=quads,glutes');
  });

  it('falls back when there are no muscles, no results, or the API fails (offline)', async () => {
    const get = vi.fn(async () => [stretch]);
    expect(await loadStretches([], get)).toBe(FALLBACK_STRETCHES);
    expect(get).not.toHaveBeenCalled();
    expect(await loadStretches(['quads'], async () => [])).toBe(FALLBACK_STRETCHES);
    expect(await loadStretches(['quads'], async () => { throw new TypeError('Load failed'); })).toBe(FALLBACK_STRETCHES);
  });
});

// The summary screen after a mid-workout swap/add. It used to never appear:
// the local entry had no primaryMuscles and deriveWorkoutType (used by the
// summary card for its theme and label) threw on it. Everything the summary
// screen computes from the workout is run here on entries built the way the
// log page builds them.
describe('summary after a swap or add mid-workout', () => {
  const planned = (id: number, name: string, primaryMuscles: string[]): LogExercise =>
    exercise(id, name, [set(id, done)], { exercise: { id: id * 10, name, primaryMuscles } });
  const bench = planned(1, 'Bench Press', ['chest']);
  const press = planned(2, 'Overhead Press', ['shoulders']);
  const pushdown = planned(3, 'Tricep Pushdown', ['triceps']);
  const created = (id: number) => ({ id, sets: [set(id * 100, done)] });
  const type = (exercises: LogExercise[]) => deriveWorkoutType(exercises as unknown as WorkoutExercise[]);

  const summarize = (exercises: LogExercise[]) => ({
    summary: computeSummary(exercises, 0, 30 * 60000),
    type: type(exercises),
    stretch: workoutMuscles(exercises),
  });

  it('swap then finish: the swapped-in exercise is counted and classified by its own muscles', () => {
    const swapped = newLocalExercise(created(7), 70, 'Incline Press', null, ['chest', 'shoulders']);
    const r = summarize([swapped, press, pushdown]);
    expect(r.summary).toMatchObject({ exerciseCount: 3, totalSets: 3 });
    expect(r.summary.exercises.map((e) => e.name)).toEqual(['Incline Press', 'Overhead Press', 'Tricep Pushdown']);
    expect(r.type).toBe('push');
    expect(r.stretch).toEqual(['chest', 'shoulders', 'triceps']);
  });

  it('add then finish: the added exercise changes the type when its muscles do', () => {
    const added = newLocalExercise(created(8), 80, 'Back Squat', null, ['quads']);
    const r = summarize([bench, added]);
    expect(r.summary).toMatchObject({ exerciseCount: 2, totalSets: 2 });
    expect(r.type).toBe('full_body');
    expect(r.stretch).toEqual(['chest', 'quads']);
  });

  it('swap and add in one workout', () => {
    const swapped = newLocalExercise(created(7), 70, 'Incline Press', null, ['chest']);
    const added = newLocalExercise(created(8), 80, 'Chest Fly', null, ['chest']);
    const r = summarize([swapped, press, pushdown, added]);
    expect(r.summary).toMatchObject({ exerciseCount: 4, totalSets: 4 });
    expect(r.type).toBe('push');
  });

  it('no muscle data at all (older cached alternative): still a summary, typed by the other exercises', () => {
    const swapped = newLocalExercise(created(7), 70, 'Incline Press', null);
    const added = newLocalExercise(created(8), 80, 'Chest Fly', null, null);
    const r = summarize([swapped, press, pushdown, added]);
    expect(r.summary).toMatchObject({ exerciseCount: 4, totalSets: 4 });
    expect(r.type).toBe('push');
    expect(type([swapped, added])).toBe('full_body');
  });

  it('an entry with no primaryMuscles key (restored from a pre-fix local cache) does not throw', () => {
    const stale = exercise(9, 'Barbell Curl', [set(9, done)]);
    expect(() => summarize([bench, stale])).not.toThrow();
    expect(type([bench, stale])).toBe('push');
  });
});
