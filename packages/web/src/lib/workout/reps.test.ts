import { describe, it, expect } from 'vitest';
import { parseReps } from './reps';

describe('parseReps', () => {
  it.each([
    ['8', 8],
    ['', 0],
    ['abc', 0],
    ['-1', 0],
    ['0', 0],
    ['7.9', 7],
    ['  12 ', 12],
    ['-0', 0],
  ])('parseReps(%j) is %d', (input, expected) => {
    expect(parseReps(input)).toBe(expected);
  });
});
