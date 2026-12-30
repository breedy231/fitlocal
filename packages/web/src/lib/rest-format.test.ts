import { describe, expect, it } from 'vitest';
import { formatRestSeconds } from './rest-format';

describe('formatRestSeconds', () => {
  it.each([
    [45, '45s'],
    [60, '1m'],
    [90, '1m 30s'],
    [120, '2m'],
    [150, '2m 30s'],
  ])('%i seconds reads %s', (seconds, expected) => {
    expect(formatRestSeconds(seconds)).toBe(expected);
  });
});
