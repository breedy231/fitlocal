import { describe, expect, it } from 'vitest';
import { hideMobilityFromSearch, isCardioName, isMobilityName, isTreadmillName } from './exercise-kind';

describe('isTreadmillName', () => {
  it.each(['Treadmill', 'Treadmill Walk', 'Incline Treadmill Walking', 'Walking', 'Incline Walking'])(
    '%s → treadmill UI',
    (name) => {
      expect(isTreadmillName(name)).toBe(true);
      expect(isCardioName(name)).toBe(true);
    }
  );

  it.each(['Walking Lunge', 'Walking Lunges', 'Dumbbell Walking Lunge', 'walking lunge'])(
    '%s → strength (weight input), not treadmill',
    (name) => {
      expect(isTreadmillName(name)).toBe(false);
      expect(isCardioName(name)).toBe(false);
    }
  );

  it.each(['Stationary Bike', 'Rowing Machine', 'Elliptical', 'Stair Climber'])(
    '%s → plain cardio, not treadmill',
    (name) => {
      expect(isCardioName(name)).toBe(true);
      expect(isTreadmillName(name)).toBe(false);
    }
  );

  it.each(['Barbell Squat', 'Farmer Walk', 'Walkout', 'Crunch'])('%s → strength', (name) => {
    expect(isTreadmillName(name)).toBe(false);
    expect(isCardioName(name)).toBe(false);
  });
});

describe('isMobilityName', () => {
  it.each(['Foam Roll Lats', 'Wall Slide Stretch', 'Shoulder Squeeze', 'Forward Arm Circle'])('%s is a mobility move', (name) => {
    expect(isMobilityName(name)).toBe(true);
  });
  it.each(['Dumbbell Row', 'Dumbbell Shoulder Press', 'Weighted Wall Sit', 'Treadmill'])('%s is not', (name) => {
    expect(isMobilityName(name)).toBe(false);
  });
});

describe('hideMobilityFromSearch', () => {
  const results = [
    { id: 1, name: 'Barbell Hip Thrust' },
    { id: 2, name: 'Foam Roll Glutes' },
    { id: 3, name: 'Glute Bridge' },
    { id: 4, name: 'Glute Stretch' },
  ];

  it('hides mobility moves when the query is an ordinary lift search', () => {
    expect(hideMobilityFromSearch(results, 'glute').map((r) => r.id)).toEqual([1, 3]);
  });

  it('shows them when the query itself asks for one', () => {
    expect(hideMobilityFromSearch(results, 'foam roll').map((r) => r.id)).toEqual([1, 2, 3, 4]);
    expect(hideMobilityFromSearch(results, 'Glute Stretch').map((r) => r.id)).toEqual([1, 2, 3, 4]);
  });

  it('keeps the original order and does not mutate the input', () => {
    const copy = [...results];
    hideMobilityFromSearch(results, 'glute');
    expect(results).toEqual(copy);
  });
});
