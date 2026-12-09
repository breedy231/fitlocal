import { describe, expect, it, vi } from 'vitest';
import type { LogWorkout, SetData } from './log-types';
import {
  createSetSync, initWorkout, readCachedWorkout, reapplyLocalEdits, sameSetValues, setSaveBody, writeCachedWorkout,
  type CachedWorkout,
} from './workout-cache';

const set = (id: number, over: Partial<SetData> = {}): SetData => ({
  id, workoutExerciseId: 1, reps: 8, weightKg: 40, isWarmup: false, rpe: null, multiplier: 1,
  durationSeconds: null, distanceMeters: null, resistance: null, completed: false, ...over,
});

const workout = (sets: SetData[]): LogWorkout => ({
  id: 7, date: '2026-01-02',
  exercises: [{ id: 1, exerciseId: 10, exercise: { id: 10, name: 'Bench Press' }, sets }],
});

function memoryStorage() {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
}

describe('workout cache storage', () => {
  it('round-trips the workout and its dirty marks', () => {
    const store = memoryStorage();
    writeCachedWorkout('7', workout([set(1)]), { 1: 123 }, store);
    expect(readCachedWorkout('7', store)).toEqual({ v: 2, workout: workout([set(1)]), dirty: { 1: 123 } });
    expect(readCachedWorkout('8', store)).toBeNull();
  });

  it('reads an old cache (bare workout, no dirty tracking)', () => {
    const store = memoryStorage();
    store.data.set('fitlocal-workout-7', JSON.stringify(workout([set(1)])));
    expect(readCachedWorkout('7', store)).toEqual({ v: 2, workout: workout([set(1)]), dirty: {} });
  });

  it('corrupt or unrecognised entries read as no cache', () => {
    const store = memoryStorage();
    store.data.set('fitlocal-workout-7', '{not json');
    store.data.set('fitlocal-workout-8', JSON.stringify({ hello: 1 }));
    expect(readCachedWorkout('7', store)).toBeNull();
    expect(readCachedWorkout('8', store)).toBeNull();
  });

  it('a full or unavailable storage never throws', () => {
    const full = { setItem: () => { throw new Error('QuotaExceededError'); } };
    expect(() => writeCachedWorkout('7', workout([]), {}, full)).not.toThrow();
    expect(() => writeCachedWorkout('7', workout([]), {}, undefined)).not.toThrow();
    expect(readCachedWorkout('7', undefined)).toBeNull();
  });
});

describe('sameSetValues', () => {
  it('compares only the fields the page edits', () => {
    expect(sameSetValues(set(1), set(1, { multiplier: 2, durationSeconds: 99 }))).toBe(true);
    expect(sameSetValues(set(1), set(1, { reps: 9 }))).toBe(false);
    expect(sameSetValues(set(1), set(1, { distanceMeters: 1000 }))).toBe(false);
  });

  it('treats null and undefined alike, and completed as truthy/falsy', () => {
    expect(sameSetValues(set(1, { rpe: null }), set(1, { rpe: undefined as unknown as null }))).toBe(true);
    expect(sameSetValues(set(1, { completed: false }), set(1, { completed: 0 as unknown as boolean }))).toBe(true);
    expect(sameSetValues(set(1, { completed: true }), set(1, { completed: false }))).toBe(false);
  });
});

describe('setSaveBody', () => {
  it('sends the editable fields with completed as a real boolean', () => {
    expect(setSaveBody(set(1, { reps: 5, weightKg: 60, rpe: 8, distanceMeters: 1609, resistance: 3, completed: 1 as unknown as boolean }))).toEqual({
      reps: 5, weightKg: 60, rpe: 8, distanceMeters: 1609, resistance: 3, completed: true,
    });
  });

  it('never sends duration, energy or source, so a save cannot wipe Apple-measured values', () => {
    const body = setSaveBody(set(1, { durationSeconds: 1930, energyKcal: 410, source: 'apple_health' }));
    expect(Object.keys(body).sort()).toEqual(['completed', 'distanceMeters', 'reps', 'resistance', 'rpe', 'weightKg']);
  });
});

describe('reapplyLocalEdits', () => {
  const cachedWith = (sets: SetData[], dirty: Record<number, number>): CachedWorkout => ({ v: 2, workout: workout(sets), dirty });

  it('carries an unsynced local edit onto the fresh server copy and reports it', () => {
    const fresh = workout([set(1), set(2)]);
    const { unsynced, stillDirty } = reapplyLocalEdits(fresh, cachedWith([set(1, { reps: 6, weightKg: 45, completed: true }), set(2)], { 1: 500 }));
    expect(fresh.exercises[0].sets[0]).toMatchObject({ reps: 6, weightKg: 45, completed: true });
    expect(unsynced.map((s) => s.id)).toEqual([1]);
    expect(stillDirty).toEqual({ 1: 500 });
  });

  it('a local difference that was never marked dirty loses to the server', () => {
    const fresh = workout([set(1, { reps: 10 })]);
    const { unsynced, stillDirty } = reapplyLocalEdits(fresh, cachedWith([set(1, { reps: 6 })], {}));
    expect(fresh.exercises[0].sets[0].reps).toBe(10);
    expect(unsynced).toEqual([]);
    expect(stillDirty).toEqual({});
  });

  it('a dirty set the server already matches is cleared, not re-sent', () => {
    const fresh = workout([set(1, { reps: 6 })]);
    const { unsynced, stillDirty } = reapplyLocalEdits(fresh, cachedWith([set(1, { reps: 6 })], { 1: 500 }));
    expect(unsynced).toEqual([]);
    expect(stillDirty).toEqual({});
  });

  it('ignores dirty marks for sets the server no longer has (swapped or deleted elsewhere)', () => {
    const fresh = workout([set(3)]);
    const { unsynced, stillDirty } = reapplyLocalEdits(fresh, cachedWith([set(1, { reps: 6 })], { 1: 500 }));
    expect(unsynced).toEqual([]);
    expect(stillDirty).toEqual({});
    expect(fresh.exercises[0].sets).toEqual([set(3)]);
  });

  it('leaves server-only fields (duration, source) alone', () => {
    const fresh = workout([set(1, { durationSeconds: 1930, source: 'apple_health' })]);
    reapplyLocalEdits(fresh, cachedWith([set(1, { completed: true })], { 1: 500 }));
    expect(fresh.exercises[0].sets[0]).toMatchObject({ completed: true, durationSeconds: 1930, source: 'apple_health' });
  });
});

describe('initWorkout', () => {
  it('collapses finished exercises, opens unfinished ones, and coerces completed to boolean', () => {
    const w: LogWorkout = {
      id: 1, date: '2026-01-02',
      exercises: [
        { id: 1, exerciseId: 10, exercise: { id: 10, name: 'A' }, sets: [set(1, { completed: 1 as unknown as boolean })] },
        { id: 2, exerciseId: 11, exercise: { id: 11, name: 'B' }, sets: [set(2, { completed: true }), set(3, { completed: 0 as unknown as boolean })] },
      ],
    };
    initWorkout(w);
    expect(w.exercises.map((e) => e.expanded)).toEqual([false, true]);
    expect(w.exercises.flatMap((e) => e.sets.map((s) => s.completed))).toEqual([true, true, false]);
  });

  it('an exercise with no sets starts collapsed', () => {
    const w = workout([]);
    initWorkout(w);
    expect(w.exercises[0].expanded).toBe(false);
  });
});

describe('createSetSync', () => {
  function setup(reply: (path: string) => Promise<SetData | undefined>) {
    let clock = 1000;
    const onChange = vi.fn();
    const request = vi.fn((path: string, _init: { method: string; body: string }) => reply(path));
    const sync = createSetSync(request, onChange, () => clock);
    return { sync, request, onChange, tick: (ms: number) => { clock += ms; } };
  }

  it('mark records the edit time and notifies', () => {
    const { sync, onChange } = setup(async () => undefined);
    sync.mark(set(1));
    expect(sync.dirty).toEqual({ 1: 1000 });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('a confirmed save PATCHes the set and clears its mark', async () => {
    const { sync, request } = setup(async () => set(1));
    const s = set(1, { reps: 5, completed: true });
    sync.mark(s);
    await sync.save(s);
    expect(request).toHaveBeenCalledWith('/sets/1', { method: 'PATCH', body: JSON.stringify(setSaveBody(s)) });
    expect(sync.dirty).toEqual({});
  });

  it('isDirty is true only between an edit and its confirmed save', async () => {
    const { sync } = setup(async () => set(1));
    const s = set(1);
    expect(sync.isDirty(s)).toBe(false);
    sync.mark(s);
    expect(sync.isDirty(s)).toBe(true);
    await sync.save(s);
    expect(sync.isDirty(s)).toBe(false);
  });

  it('a save queued offline (resolves undefined) keeps the set dirty', async () => {
    const { sync } = setup(async () => undefined);
    const s = set(1);
    sync.mark(s);
    await sync.save(s);
    expect(sync.dirty).toEqual({ 1: 1000 });
  });

  it('an edit made while the save was in flight keeps the set dirty', async () => {
    let release!: (v: SetData) => void;
    const { sync, tick } = setup(() => new Promise<SetData | undefined>((r) => { release = r; }));
    const s = set(1);
    sync.mark(s);
    const saving = sync.save(s);
    tick(50);
    sync.mark(s);
    release(set(1));
    await saving;
    expect(sync.dirty).toEqual({ 1: 1050 });
  });

  it('a failed save rejects and keeps the set dirty', async () => {
    const { sync } = setup(async () => { throw new Error('500'); });
    const s = set(1);
    sync.mark(s);
    await expect(sync.save(s)).rejects.toThrow('500');
    expect(sync.dirty).toEqual({ 1: 1000 });
  });

  it('reset replaces the marks and forget drops one', () => {
    const { sync } = setup(async () => undefined);
    sync.reset({ 1: 1, 2: 2 });
    sync.forget(1);
    expect(sync.dirty).toEqual({ 2: 2 });
  });
});
