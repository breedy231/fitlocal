import { describe, it, expect } from 'vitest';
import { opensStretchSection, scrollBehaviorFor } from './stretch-reveal';

describe('opensStretchSection', () => {
  it.each(['Foam Roll Quads', 'Hamstring Stretch', "World's Greatest Stretch", 'Cat-Cow Mobility', 'Hip Flexor Stretch'])(
    'a stretch or mobility add (%s) opens the section',
    name => {
      expect(opensStretchSection({ exercise: { name } })).toBe(true);
    },
  );

  it.each(['Barbell Bench Press', 'Treadmill Run', 'Cable Row', 'Crunch', 'Romanian Deadlift'])(
    'a lift or cardio add (%s) leaves it closed',
    name => {
      expect(opensStretchSection({ exercise: { name } })).toBe(false);
    },
  );

  it('an exercise with no name never opens it', () => {
    expect(opensStretchSection({})).toBe(false);
    expect(opensStretchSection({ exercise: null })).toBe(false);
  });
});

describe('scrollBehaviorFor', () => {
  it('smooth by default, instant when the user prefers reduced motion', () => {
    expect(scrollBehaviorFor(false)).toBe('smooth');
    expect(scrollBehaviorFor(true)).toBe('auto');
  });
});
