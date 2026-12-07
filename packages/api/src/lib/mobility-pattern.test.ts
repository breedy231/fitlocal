import { describe, it, expect } from 'vitest';
import { MOBILITY_PATTERN } from 'fitlocal-shared';

// MOBILITY_PATTERN is the single source of truth for stretch / mobility /
// foam-roll moves. Names come from the real exercise corpus.
describe('MOBILITY_PATTERN', () => {
  const MOBILITY = [
    'Foam Roll Upper Back',
    'Foam Roll Glutes',
    'Wall Slide Stretch',
    'Wall Slide',
    'Shoulder Squeeze',
    'Scapular Squeeze',
    'Forward Arm Circle',
    'Backward Arm Circle',
    'Hip Flexor Stretch',
    'Cat Cow',
  ];

  // Loaded or conditioning look-alikes that share a word and must stay lifts.
  const NOT_MOBILITY = [
    'Dumbbell Squeeze Press',
    'Dumbbell Shoulder Squeeze Press',
    'Weighted Wall Sit',
    'Wall Ball',
    'Dumbbell Shoulder Press',
    'Bird Dog Rows',
    'Kettlebell Swing',
    'Bear Crawl',
    'Dumbbell Row',
  ];

  it.each(MOBILITY)('matches %s', (name) => {
    expect(MOBILITY_PATTERN.test(name)).toBe(true);
  });

  it.each(NOT_MOBILITY)('does not match %s', (name) => {
    expect(MOBILITY_PATTERN.test(name)).toBe(false);
  });

  it('is not stateful across calls (no global flag)', () => {
    expect(MOBILITY_PATTERN.test('Foam Roll Lats')).toBe(true);
    expect(MOBILITY_PATTERN.test('Foam Roll Lats')).toBe(true);
  });
});
