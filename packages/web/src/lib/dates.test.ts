// toLocalDateStr is the browser's "today" for date pickers and report ranges.
// It must follow the device's timezone, not UTC: on a Central evening the UTC
// date is already tomorrow.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDaysStr, mondayOfStr, toLocalDateStr } from './dates';

const ORIGINAL_TZ = process.env.TZ;

describe('toLocalDateStr', () => {
  beforeEach(() => {
    process.env.TZ = 'America/Chicago'; // the phone's timezone
  });
  afterEach(() => {
    vi.useRealTimers();
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
  });

  it.each([
    ['2026-12-10T02:30:00Z', '2026-12-09'], // 8:30 pm CST: UTC is already Dec 10
    ['2026-12-10T05:59:59Z', '2026-12-09'], // 11:59 pm CST
    ['2026-12-10T06:00:00Z', '2026-12-10'], // midnight CST
    ['2026-07-02T04:30:00Z', '2026-07-01'], // 11:30 pm CDT (summer offset is 5 h)
    ['2027-01-01T03:00:00Z', '2026-12-31'], // New Year's Eve, 9 pm
    ['2026-03-08T07:59:00Z', '2026-03-08'], // 1:59 am CST, just before the clocks go forward
    ['2026-03-08T08:00:00Z', '2026-03-08'], // 3:00 am CDT, just after
  ])('%s is %s in Chicago', (instant, expected) => {
    expect(toLocalDateStr(new Date(instant))).toBe(expected);
  });

  it('defaults to now', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T02:30:00Z'));
    expect(toLocalDateStr()).toBe('2026-12-09');
  });

  it('pads single-digit months and days', () => {
    expect(toLocalDateStr(new Date('2026-01-05T18:00:00Z'))).toBe('2026-01-05');
  });

  it('follows whatever timezone the device is in', () => {
    process.env.TZ = 'Asia/Tokyo';
    expect(toLocalDateStr(new Date('2026-12-09T16:00:00Z'))).toBe('2026-12-10');
  });
});

// Calendar-day arithmetic on YYYY-MM-DD strings must not depend on the zone the
// device is in, so every case runs in Chicago (the phone) and in Auckland
// (UTC+12/13, the far side of the date line).
describe.each(['America/Chicago', 'Pacific/Auckland'])('date-string math in %s', (tz) => {
  beforeEach(() => {
    process.env.TZ = tz;
  });
  afterEach(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
  });

  describe('addDaysStr', () => {
    it.each([
      ['2026-12-10', 1, '2026-12-11'],
      ['2026-12-10', 0, '2026-12-10'],
      ['2026-01-31', 1, '2026-02-01'], // month rollover
      ['2026-12-31', 1, '2027-01-01'], // year rollover
      ['2026-01-01', -1, '2025-12-31'], // backwards across a year
      ['2026-03-01', -1, '2026-02-28'], // 2026 is not a leap year
      ['2028-02-28', 1, '2028-02-29'], // leap day
      ['2028-02-29', 1, '2028-03-01'],
      ['2026-02-23', 84, '2026-05-18'], // across the March 8 2026 US clock change
      ['2026-03-30', 84, '2026-06-22'], // across the April 5 2026 NZ clock change
      ['2026-12-14', 84, '2027-03-08'],
    ])('%s + %i days is %s', (date, days, expected) => {
      expect(addDaysStr(date, days)).toBe(expected);
    });

    it.each(['', 'garbage', '2026-1-5', '12/10/2026', '2026-12-10T12:00:00'])('returns %j unchanged', (input) => {
      expect(addDaysStr(input, 7)).toBe(input);
    });
  });

  describe('mondayOfStr', () => {
    it.each([
      ['2026-12-14', '2026-12-14'], // a Monday is its own week start
      ['2026-12-09', '2026-12-07'], // a Wednesday
      ['2026-12-13', '2026-12-07'], // a Sunday belongs to the week before
      ['2026-12-31', '2026-12-28'], // New Year week, Thursday
      ['2027-01-03', '2026-12-28'], // New Year week, Sunday
      ['2026-01-01', '2025-12-29'], // Jan 1 on a Thursday
      ['2026-03-08', '2026-03-02'], // the US clock-change Sunday
    ])('%s is in the week of %s', (date, expected) => {
      expect(mondayOfStr(date)).toBe(expected);
    });

    it.each(['', 'garbage', '2026-1-5'])('returns %j unchanged', (input) => {
      expect(mondayOfStr(input)).toBe(input);
    });
  });
});
