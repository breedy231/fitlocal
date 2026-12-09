import { describe, expect, it } from 'vitest';
import type { GeneratedExercise } from 'fitlocal-shared';
import { startExercisesFromGenerated } from './start-payload';

const gen = (over: Partial<GeneratedExercise>): GeneratedExercise => ({
  id: 1, name: 'Bench Press', suggestedSets: 3, suggestedReps: 8, suggestedWeightKg: 60,
  lastPerformedDaysAgo: 3, isFocus: false, isCardio: false, restSeconds: 90, ...over,
});

describe('startExercisesFromGenerated', () => {
  // The generator gives cardio suggestedReps 1 and carries the plan in
  // suggestedDurationSec. A cardio set's reps are its minutes, so sending the
  // 1 through started every generated cardio block as "1 minute".
  it('starts a cardio exercise with its planned minutes as reps', () => {
    const [cardio] = startExercisesFromGenerated([gen({ id: 5, name: 'Treadmill', isCardio: true, suggestedSets: 1, suggestedReps: 1, suggestedWeightKg: 0, suggestedDurationSec: 2700 })]);
    expect(cardio).toEqual({ exerciseId: 5, displayOrder: 0, supersetGroup: null, sets: [{ reps: 45, weightKg: 0 }] });
  });

  it('rounds the duration to whole minutes, never below 1', () => {
    const minutes = (sec: number) => startExercisesFromGenerated([gen({ name: 'Rowing Machine', isCardio: true, suggestedSets: 1, suggestedReps: 1, suggestedDurationSec: sec })])[0].sets[0].reps;
    expect(minutes(1230)).toBe(21);
    expect(minutes(20)).toBe(1);
  });

  it('leaves strength exercises as planned and keeps order and superset groups', () => {
    const out = startExercisesFromGenerated([gen({ id: 1, supersetGroup: 2 }), gen({ id: 2, name: 'Row', suggestedSets: 2, suggestedReps: 10, suggestedWeightKg: 50 })]);
    expect(out).toEqual([
      { exerciseId: 1, displayOrder: 0, supersetGroup: 2, sets: [{ reps: 8, weightKg: 60 }, { reps: 8, weightKg: 60 }, { reps: 8, weightKg: 60 }] },
      { exerciseId: 2, displayOrder: 1, supersetGroup: null, sets: [{ reps: 10, weightKg: 50 }, { reps: 10, weightKg: 50 }] },
    ]);
  });

  it('a cardio exercise with no planned duration keeps its suggested reps', () => {
    const [cardio] = startExercisesFromGenerated([gen({ name: 'Treadmill', isCardio: true, suggestedSets: 1, suggestedReps: 1 })]);
    expect(cardio.sets).toEqual([{ reps: 1, weightKg: 60 }]);
  });

  it('a strength exercise never takes a duration as reps, even if one is present', () => {
    const [ex] = startExercisesFromGenerated([gen({ suggestedDurationSec: 600 })]);
    expect(ex.sets[0].reps).toBe(8);
  });
});
