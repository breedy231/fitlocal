import { describe, it, expect } from 'vitest';
import { localDate, addDays, mondayOf, daysBetween, isCalendarDate } from './dates.js';

describe('dates', () => {
  it('localDate is the Central calendar day, even after UTC midnight', () => {
    expect(localDate(new Date('2026-12-07T00:56:00Z'))).toBe('2026-12-06'); // 6:56 pm CST
    expect(localDate(new Date('2026-07-01T04:30:00Z'))).toBe('2026-06-30'); // 11:30 pm CDT
  });

  it('addDays crosses months, years and DST changes', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-11-01', 1)).toBe('2026-11-02'); // fall back
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09'); // spring forward
  });

  it('mondayOf returns the Monday of a Mon-Sun week', () => {
    expect(mondayOf('2026-12-06')).toBe('2026-11-30'); // Sunday
    expect(mondayOf('2026-12-07')).toBe('2026-12-07'); // Monday
    expect(mondayOf('2026-12-09')).toBe('2026-12-07');
  });

  it('daysBetween counts whole days', () => {
    expect(daysBetween('2026-12-01', '2026-12-06')).toBe(5);
    expect(daysBetween('2026-10-30', '2026-11-03')).toBe(4);
    expect(daysBetween('2026-12-06', '2026-12-01')).toBe(-5);
  });

  it('isCalendarDate accepts only real YYYY-MM-DD days', () => {
    for (const ok of ['2026-12-09', '2024-02-29', '2100-01-01']) expect(isCalendarDate(ok), ok).toBe(true);
    for (const bad of ['2025-01-32', '2026-13-01', '2026-02-31', '2025-02-29', '0000-00-00', '', 'tomorrow', '2026-1-5', '2026-12-09T00:00:00Z', null, undefined, 20261209]) {
      expect(isCalendarDate(bad), String(bad)).toBe(false);
    }
  });

  // Stored dates are not all real days ("2025-01-32" has the right shape). The
  // helpers must not throw on them: a throw inside a route is a 500.
  it('addDays and mondayOf hand back a date that is not a real day unchanged, without throwing', () => {
    for (const bad of ['2025-01-32', '2026-13-01', '0000-00-00', '9999-99-99', '', 'garbage']) {
      expect(addDays(bad, 1), bad).toBe(bad);
      expect(addDays(bad, -7), bad).toBe(bad);
      expect(mondayOf(bad), bad).toBe(bad);
    }
  });

  it('daysBetween is NaN, not a throw, when either date is not a real day', () => {
    expect(daysBetween('2025-01-32', '2026-12-01')).toBeNaN();
    expect(daysBetween('2026-12-01', 'garbage')).toBeNaN();
    expect(daysBetween('2026-02-30', '2026-03-02')).toBeNaN(); // not silently "Mar 2"
  });
});
