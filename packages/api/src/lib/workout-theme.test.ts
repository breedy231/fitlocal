import { describe, it, expect } from 'vitest';
import { deriveWorkoutType, WORKOUT_THEMES, type WorkoutExercise } from 'fitlocal-shared';

// deriveWorkoutType buckets strength exercises by their first primary muscle
// (push = chest/shoulders/triceps, pull = back/biceps, legs = quads/hamstrings/
// glutes/calves) and detects cardio via the shared CARDIO_PATTERN on the name.

/** Minimal WorkoutExercise factory — only the fields deriveWorkoutType reads. */
function ex(name: string, primaryMuscles: string[] = []): WorkoutExercise {
  return {
    id: 0,
    workoutId: 0,
    exerciseId: 0,
    displayOrder: 0,
    supersetGroup: null,
    exercise: {
      id: 0,
      name,
      restSeconds: null,
      imageUrl: null,
      primaryMuscles,
      secondaryMuscles: [],
      equipment: [],
    },
    sets: [],
    restSeconds: 90,
  };
}

describe('deriveWorkoutType', () => {
  it('returns full_body for an empty workout', () => {
    expect(deriveWorkoutType([])).toBe('full_body');
  });

  it('classifies a push workout', () => {
    const w = [
      ex('Bench Press', ['chest']),
      ex('Overhead Press', ['shoulders']),
      ex('Tricep Pushdown', ['triceps']),
    ];
    expect(deriveWorkoutType(w)).toBe('push');
  });

  it('classifies a pull workout', () => {
    const w = [
      ex('Barbell Row', ['back']),
      ex('Lat Pulldown', ['back']),
      ex('Bicep Curl', ['biceps']),
    ];
    expect(deriveWorkoutType(w)).toBe('pull');
  });

  it('classifies a legs workout', () => {
    const w = [
      ex('Back Squat', ['quads']),
      ex('Romanian Deadlift', ['hamstrings']),
      ex('Hip Thrust', ['glutes']),
      ex('Calf Raise', ['calves']),
    ];
    expect(deriveWorkoutType(w)).toBe('legs');
  });

  it('classifies cardio when at least half the exercises are cardio', () => {
    const w = [
      ex('Treadmill'),
      ex('Rowing'),
      ex('Bench Press', ['chest']),
    ];
    // 2 of 3 cardio >= half → cardio
    expect(deriveWorkoutType(w)).toBe('cardio');
  });

  it('does not over-classify cardio below the half threshold', () => {
    const w = [
      ex('Treadmill'),
      ex('Bench Press', ['chest']),
      ex('Overhead Press', ['shoulders']),
    ];
    // 1 of 3 cardio < half → falls through to push
    expect(deriveWorkoutType(w)).toBe('push');
  });

  it('classifies full_body when two muscle buckets each clear 25%', () => {
    const w = [
      ex('Bench Press', ['chest']),
      ex('Overhead Press', ['shoulders']),
      ex('Barbell Row', ['back']),
      ex('Back Squat', ['quads']),
    ];
    // push=2 (50%), pull=1 (25%), legs=1 (25%) → 3 buckets >= 25% → full_body
    expect(deriveWorkoutType(w)).toBe('full_body');
  });

  it('falls back to full_body when muscle data is missing', () => {
    const w = [ex('Mystery Lift'), ex('Another Lift')];
    expect(deriveWorkoutType(w)).toBe('full_body');
  });

  it('ignores cardio exercises when bucketing strength work', () => {
    const w = [
      ex('Treadmill'),
      ex('Bench Press', ['chest']),
      ex('Overhead Press', ['shoulders']),
      ex('Tricep Pushdown', ['triceps']),
    ];
    // 1 of 4 cardio < half; strength is all-push → push
    expect(deriveWorkoutType(w)).toBe('push');
  });

  it('has a theme for every workout type', () => {
    for (const type of ['push', 'pull', 'legs', 'cardio', 'full_body'] as const) {
      expect(WORKOUT_THEMES[type]).toMatchObject({
        accent: expect.stringMatching(/^#[0-9a-f]{6}$/i),
        secondary: expect.stringMatching(/^#[0-9a-f]{6}$/i),
      });
    }
  });
});

// An exercise swapped in or added mid-workout used to exist on the log page as
// { id, name } only, with no primaryMuscles, until the page was reloaded. The
// post-workout summary card passes that workout to deriveWorkoutType, which
// threw "Cannot read properties of undefined (reading '0')", so after "Skip
// Cool Down" the summary never rendered and the page stayed on the cool-down
// screen. The log page now carries the muscles, and deriveWorkoutType treats
// missing muscle data as unclassified so a classification detail can never
// block the summary again.
describe('deriveWorkoutType with incomplete muscle data', () => {
  /** An exercise as the log page used to hold it after a swap/add: no primaryMuscles at all. */
  function bare(name: string): WorkoutExercise {
    const e = ex(name);
    delete (e.exercise as { primaryMuscles?: string[] }).primaryMuscles;
    return e;
  }

  it('does not throw when an exercise has no primaryMuscles', () => {
    expect(() => deriveWorkoutType([ex('Bench Press', ['chest']), bare('Barbell Curl')])).not.toThrow();
  });

  it('missing primaryMuscles classifies exactly like an empty list', () => {
    const rest = [ex('Bench Press', ['chest']), ex('Overhead Press', ['shoulders']), ex('Back Squat', ['quads'])];
    for (const others of [rest, rest.slice(0, 2), rest.slice(0, 1), []]) {
      expect(deriveWorkoutType([...others, bare('Barbell Curl')])).toBe(deriveWorkoutType([...others, ex('Barbell Curl')]));
    }
  });

  it('swap then finish / add then finish / both: the known exercises still decide the type', () => {
    const push = [ex('Bench Press', ['chest']), ex('Overhead Press', ['shoulders']), ex('Tricep Pushdown', ['triceps'])];
    // swap: one slot replaced by a bare exercise
    expect(deriveWorkoutType([bare('Incline Press'), push[1], push[2]])).toBe('push');
    // add: a bare exercise appended
    expect(deriveWorkoutType([...push, bare('Chest Fly')])).toBe('push');
    // both
    expect(deriveWorkoutType([bare('Incline Press'), push[1], push[2], bare('Chest Fly')])).toBe('push');
  });

  it('a workout of only unclassified exercises is full_body', () => {
    expect(deriveWorkoutType([bare('Incline Press'), bare('Chest Fly')])).toBe('full_body');
  });

  it('a bare cardio exercise is still cardio by name', () => {
    expect(deriveWorkoutType([bare('Treadmill')])).toBe('cardio');
  });

  it('null, a non-array, or a missing exercise record are unclassified, not a crash', () => {
    const nulled = ex('Barbell Curl');
    (nulled.exercise as unknown as { primaryMuscles: unknown }).primaryMuscles = null;
    const stringy = ex('Barbell Curl');
    (stringy.exercise as unknown as { primaryMuscles: unknown }).primaryMuscles = '["biceps"]';
    const orphan = ex('x');
    delete (orphan as { exercise?: unknown }).exercise;
    expect(deriveWorkoutType([ex('Bench Press', ['chest']), nulled, stringy, orphan])).toBe('push');
  });
});
