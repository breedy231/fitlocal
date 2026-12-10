import { describe, expect, it } from 'vitest';
import { cardioBlockToAdd, pickCardioExercise } from './add-cardio';

const ex = (id: number, name: string) => ({ id, name });

describe('pickCardioExercise', () => {
  // "+ Add cardio" used to add { id: 0, name: 'Treadmill' }. Start then sent
  // exerciseId 0, which the API refuses, so the workout could not be started.
  it('returns a real exercise from the catalog, never a made-up id', () => {
    const picked = pickCardioExercise([ex(4, 'Barbell Bench Press'), ex(9, 'Treadmill Walk'), ex(12, 'Elliptical Trainer')], []);
    expect(picked).toEqual(ex(9, 'Treadmill Walk'));
  });

  it('prefers a treadmill, then any other cardio exercise', () => {
    expect(pickCardioExercise([ex(12, 'Elliptical Trainer'), ex(9, 'Treadmill')], [])?.id).toBe(9);
    expect(pickCardioExercise([ex(4, 'Bench Press'), ex(12, 'Elliptical Trainer')], [])?.id).toBe(12);
  });

  it('skips exercises already in the workout', () => {
    expect(pickCardioExercise([ex(9, 'Treadmill'), ex(12, 'Elliptical Trainer')], [9])?.id).toBe(12);
  });

  it('does not take "crunch" for a run, or a stretch for cardio', () => {
    expect(pickCardioExercise([ex(1, 'Exercise Ball Crunch'), ex(2, 'Hamstring Stretch')], [])).toBeNull();
    expect(pickCardioExercise([], [])).toBeNull();
  });
});

describe('cardioBlockToAdd', () => {
  it('builds a 45-minute, one-set cardio block for the picked exercise', () => {
    expect(cardioBlockToAdd(ex(9, 'Treadmill'))).toEqual({
      id: 9, name: 'Treadmill', suggestedSets: 1, suggestedReps: 1, suggestedWeightKg: 0,
      lastPerformedDaysAgo: 0, isFocus: false, isCardio: true, suggestedDurationSec: 2700, restSeconds: 0,
    });
  });
});
