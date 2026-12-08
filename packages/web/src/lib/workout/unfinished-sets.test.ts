import { describe, it, expect } from 'vitest';
import { planFinish, pluralize, unfinishedSummary, type FinishExercise } from './unfinished-sets';

const ex = (id: number, isCardio: boolean, done: boolean[]): FinishExercise => ({
  id,
  isCardio,
  sets: done.map((c, i) => ({ id: id * 10 + i, completed: c })),
});

describe('planFinish', () => {
  it('everything done: nothing unfinished', () => {
    const p = planFinish([ex(1, false, [true, true]), ex(2, false, [true])]);
    expect(p).toMatchObject({ unfinishedSetCount: 0, unfinishedExerciseCount: 0, completedSetCount: 3 });
    expect(p.removeSetIds).toEqual([]);
    expect(p.removeExerciseIds).toEqual([]);
  });

  it('partially done exercise: remove only its unfinished sets', () => {
    const p = planFinish([ex(1, false, [true, false, false])]);
    expect(p.unfinishedSetCount).toBe(2);
    expect(p.unfinishedExerciseCount).toBe(1);
    expect(p.removeSetIds).toEqual([11, 12]);
    expect(p.removeExerciseIds).toEqual([]);
  });

  it('exercise with no done sets is removed whole, not set by set', () => {
    const p = planFinish([ex(1, false, [false, false, false]), ex(2, false, [true])]);
    expect(p.removeExerciseIds).toEqual([1]);
    expect(p.removeSetIds).toEqual([]);
    expect(p.unfinishedSetCount).toBe(3);
    expect(p.completedSetCount).toBe(1);
  });

  it('counts sets across exercises', () => {
    const p = planFinish([ex(1, false, [true, false]), ex(2, false, [false, false]), ex(3, false, [true])]);
    expect(p.unfinishedSetCount).toBe(3);
    expect(p.unfinishedExerciseCount).toBe(2);
  });

  it('cardio sets are never unfinished; unticked ones are auto-completed', () => {
    const p = planFinish([ex(1, true, [false]), ex(2, false, [true, true])]);
    expect(p.unfinishedSetCount).toBe(0);
    expect(p.autoCompleteSetIds).toEqual([10]);
    expect(p.removeSetIds).toEqual([]);
    expect(p.removeExerciseIds).toEqual([]);
  });

  it('cardio-only workout never triggers the sheet', () => {
    expect(planFinish([ex(1, true, [false, false])]).unfinishedSetCount).toBe(0);
  });

  it('treats null/undefined completed as not done', () => {
    const p = planFinish([{ id: 1, isCardio: false, sets: [{ id: 5, completed: null }, { id: 6 }, { id: 7, completed: true }] }]);
    expect(p.removeSetIds).toEqual([5, 6]);
  });

  it('exercise with no sets is left alone', () => {
    const p = planFinish([ex(1, false, [])]);
    expect(p.unfinishedSetCount).toBe(0);
    expect(p.removeExerciseIds).toEqual([]);
  });

  it('cardio exercise with zero sets: no ids, all counts 0', () => {
    expect(planFinish([ex(1, true, [])])).toEqual({
      unfinishedSetCount: 0,
      unfinishedExerciseCount: 0,
      completedSetCount: 0,
      removeSetIds: [],
      removeExerciseIds: [],
      autoCompleteSetIds: [],
    });
  });

  it('nothing done at all: completedSetCount is 0', () => {
    expect(planFinish([ex(1, false, [false])]).completedSetCount).toBe(0);
  });
});

describe('planFinish: stretch (mobility) moves', () => {
  // Unticked stretch sets are ignored: not counted, not removed, not ticked.
  const stretch = (id: number, done: boolean[]): FinishExercise => ({ ...ex(id, false, done), isMobility: true });

  it('lifts all done, stretches unticked: nothing unfinished (no sheet)', () => {
    const p = planFinish([ex(1, false, [true, true]), stretch(2, [false, false]), stretch(3, [false])]);
    expect(p).toEqual({
      unfinishedSetCount: 0,
      unfinishedExerciseCount: 0,
      completedSetCount: 2,
      removeSetIds: [],
      removeExerciseIds: [],
      autoCompleteSetIds: [],
    });
  });

  it('a lift with unticked sets plus unticked stretches: counts and removes the lift only', () => {
    const p = planFinish([ex(1, false, [true, false, false]), stretch(2, [false, false]), ex(3, false, [false])]);
    expect(p.unfinishedSetCount).toBe(3);
    expect(p.unfinishedExerciseCount).toBe(2);
    expect(p.removeSetIds).toEqual([11, 12]);
    expect(p.removeExerciseIds).toEqual([3]);
    expect(p.autoCompleteSetIds).toEqual([]);
  });

  it('only stretches, none ticked: same as an empty workout', () => {
    expect(planFinish([stretch(1, [false, false])])).toEqual(planFinish([]));
  });

  it('a stretch with 1 of 3 sets ticked: the ticked set stays (counted), the others are ignored', () => {
    const p = planFinish([ex(1, false, [false]), stretch(2, [true, false, false])]);
    expect(p.unfinishedSetCount).toBe(1);
    expect(p.completedSetCount).toBe(1);
    expect(p.removeSetIds).toEqual([]);
    expect(p.removeExerciseIds).toEqual([1]);
  });
});

describe('unfinishedSummary', () => {
  it('pluralizes', () => {
    expect(unfinishedSummary({ unfinishedSetCount: 3, unfinishedExerciseCount: 2 })).toBe("3 sets across 2 exercises aren't marked done.");
    expect(unfinishedSummary({ unfinishedSetCount: 1, unfinishedExerciseCount: 1 })).toBe("1 set across 1 exercise isn't marked done.");
  });

  it('2 sets in 1 exercise', () => {
    expect(unfinishedSummary({ unfinishedSetCount: 2, unfinishedExerciseCount: 1 })).toBe("2 sets across 1 exercise aren't marked done.");
  });
});

describe('pluralize', () => {
  it('uses the given plural, singular for exactly 1, and the default "s"', () => {
    expect(pluralize(2, 'box', 'boxes')).toBe('2 boxes');
    expect(pluralize(1, 'box', 'boxes')).toBe('1 box');
    expect(pluralize(0, 'set')).toBe('0 sets');
  });
});
