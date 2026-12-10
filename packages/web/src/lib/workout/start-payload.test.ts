import { describe, expect, it } from 'vitest';
import type { GeneratedExercise } from 'fitlocal-shared';
import { DEFAULT_CARDIO_MINUTES, parseTargetReps, planCardioMinutes, startExercisesFromPlan, startExercisesFromGenerated } from './start-payload';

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

// Program and routine starts built their own payload. For cardio the API
// returns suggestedReps 1 (progression has no rep target for cardio) and
// `targetSets || 3` could make three sets, so a program's treadmill block
// started as up to three "1 minute" sets.
describe('startExercisesFromPlan (program and routine starts)', () => {
  const item = (over: Record<string, unknown>) => ({
    exerciseId: 1, exerciseName: 'Barbell Bench Press', targetSets: 3, targetReps: '8', suggestedReps: 6, suggestedWeightKg: 60, ...over,
  });

  it('a cardio exercise starts as one set of its planned minutes', () => {
    const [cardio] = startExercisesFromPlan([item({ exerciseId: 9, exerciseName: 'Treadmill', targetSets: null, targetReps: '30', suggestedReps: 1, suggestedWeightKg: 0 })]);
    expect(cardio).toEqual({ exerciseId: 9, displayOrder: 0, sets: [{ reps: 30, weightKg: 0 }] });
  });

  it('reads minutes from "20 min", and uses the default block when the plan gives none', () => {
    const minutes = (targetReps: string | null, targetSets: number | null = 3) =>
      startExercisesFromPlan([item({ exerciseName: 'Elliptical Trainer', targetSets, targetReps, suggestedReps: 1, suggestedWeightKg: null })])[0].sets;
    expect(minutes('20 min')).toEqual([{ reps: 20, weightKg: 0 }]);
    expect(minutes(null, null)).toEqual([{ reps: DEFAULT_CARDIO_MINUTES, weightKg: 0 }]);
    expect(minutes('AMRAP')).toEqual([{ reps: DEFAULT_CARDIO_MINUTES, weightKg: 0 }]);
    expect(DEFAULT_CARDIO_MINUTES).toBe(15);
  });

  it('never matches "run" inside "crunch": a crunch stays a strength exercise', () => {
    const [crunch] = startExercisesFromPlan([item({ exerciseName: 'Exercise Ball Crunch', targetSets: 3, targetReps: '15', suggestedReps: 12, suggestedWeightKg: 0 })]);
    expect(crunch.sets).toEqual([{ reps: 12, weightKg: 0 }, { reps: 12, weightKg: 0 }, { reps: 12, weightKg: 0 }]);
  });

  it('strength exercises are built exactly as before', () => {
    const out = startExercisesFromPlan([
      item({}),
      item({ exerciseId: 2, exerciseName: 'Row', targetSets: null, targetReps: '12', suggestedReps: null, suggestedWeightKg: null }),
      item({ exerciseId: 3, exerciseName: 'Pull Up', targetSets: 2, targetReps: 'AMRAP', suggestedReps: null, suggestedWeightKg: null }),
      item({ exerciseId: 4, exerciseName: 'Curl', targetSets: 0, targetReps: null, suggestedReps: null, suggestedWeightKg: 10 }),
    ]);
    expect(out).toEqual([
      { exerciseId: 1, displayOrder: 0, sets: Array(3).fill({ reps: 6, weightKg: 60 }) },
      { exerciseId: 2, displayOrder: 1, sets: Array(3).fill({ reps: 12, weightKg: 0 }) },
      { exerciseId: 3, displayOrder: 2, sets: Array(2).fill({ reps: 1, weightKg: 0 }) },
      { exerciseId: 4, displayOrder: 3, sets: Array(3).fill({ reps: 10, weightKg: 10 }) },
    ]);
  });

  // The program/routine preview used to print cardio as "3 × 30" (sets × reps)
  // while Start created one 30-minute set. The preview reads the same value.
  it('planCardioMinutes is what the preview shows and what Start sends; null for strength', () => {
    expect(planCardioMinutes({ exerciseName: 'Treadmill', targetReps: '30' })).toBe(30);
    expect(planCardioMinutes({ exerciseName: 'Elliptical Trainer', targetReps: null })).toBe(15);
    expect(planCardioMinutes({ exerciseName: 'Exercise Ball Crunch', targetReps: '15' })).toBeNull();
    expect(planCardioMinutes({ exerciseName: 'Barbell Bench Press', targetReps: '5' })).toBeNull();
  });

  it('parseTargetReps: number, AMRAP, junk and missing', () => {
    expect(parseTargetReps('12')).toBe(12);
    expect(parseTargetReps('amrap')).toBe(1);
    expect(parseTargetReps('abc')).toBe(10);
    expect(parseTargetReps(null)).toBe(10);
  });
});
