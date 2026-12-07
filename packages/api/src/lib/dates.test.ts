import { describe, it, expect } from 'vitest';
import { localDate, addDays, mondayOf, daysBetween } from './dates.js';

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
});
