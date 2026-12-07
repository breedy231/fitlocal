import { describe, expect, it } from 'vitest';
import { formatDaysAgo } from './days-ago';

describe('formatDaysAgo', () => {
  it.each([
    [0, 'today'],
    [0.3, 'today'],
    [0.99, 'today'],
    [1, '1d ago'],
    [1.4, '1d ago'],
    [1.5, '2d ago'],
    [2.2, '2d ago'],
    [178.7, '179d ago'],
    [998, '998d ago'],
    [998.6, 'never'],
    [999, 'never'],
    [5000, 'never'],
    [Infinity, 'never'],
    [-1, 'today'],
    [-0.4, 'today'],
    [NaN, 'today'],
  ])('%s -> %s', (days, label) => {
    expect(formatDaysAgo(days)).toBe(label);
  });
});
