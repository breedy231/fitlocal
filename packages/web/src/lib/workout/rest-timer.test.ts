import { describe, expect, it } from 'vitest';
import { formatRestTime, isRestOver, remainingSeconds, restProgressPercent, shouldWarn } from './rest-timer';

describe('remainingSeconds', () => {
  const now = 1_000_000;
  it.each([
    ['a full 90s', now + 90_000, 90],
    ['rounds a partial second up', now + 89_001, 90],
    ['1ms left is 1s', now + 1, 1],
    ['exactly now is 0', now, 0],
    ['past the end is never negative', now - 5_000, 0],
  ])('%s', (_label, end, expected) => {
    expect(remainingSeconds(end, now)).toBe(expected);
  });
});

describe('shouldWarn', () => {
  it.each([
    [10, false, true],
    [11, false, false],
    [1, false, true],
    [0, false, false],
    [5, true, false],
  ])('(%i left, already warned %s) -> %s', (left, warned, expected) => {
    expect(shouldWarn(left, warned)).toBe(expected);
  });

  it('a 10s rest warns on its first tick', () => {
    const now = 5_000;
    expect(shouldWarn(remainingSeconds(now + 10_000, now), false)).toBe(true);
  });
});

describe('isRestOver', () => {
  it.each([[0, true], [-1, true], [1, false]])('%i -> %s', (left, expected) => {
    expect(isRestOver(left)).toBe(expected);
  });
});

describe('formatRestTime', () => {
  it.each([
    [0, '0:00'],
    [5, '0:05'],
    [60, '1:00'],
    [90, '1:30'],
    [600, '10:00'],
    [3725, '62:05'],
  ])('%i -> %s', (seconds, expected) => {
    expect(formatRestTime(seconds)).toBe(expected);
  });
});

describe('restProgressPercent', () => {
  it.each([
    [90, 90, 0],
    [90, 45, 50],
    [90, 0, 100],
    [0, 0, 0],
  ])('(total %i, left %i) -> %i', (total, left, expected) => {
    expect(restProgressPercent(total, left)).toBe(expected);
  });
});

describe('a simulated 30s rest, stepped like the 250ms interval', () => {
  it('warns exactly once at 10s left and is over exactly when the end time is reached', () => {
    const start = 100_000;
    const end = start + 30_000;
    let warned = false;
    const warnAt: number[] = [];
    let overAt: number | null = null;
    for (let now = start; now <= start + 31_000; now += 250) {
      const left = remainingSeconds(end, now);
      if (shouldWarn(left, warned)) { warned = true; warnAt.push(now); }
      if (isRestOver(left) && overAt === null) overAt = now;
    }
    // The first step with 10 seconds left: end - now is in (9000, 10000].
    expect(warnAt).toEqual([end - 10_000]);
    expect(overAt).toBe(end);
  });
});
