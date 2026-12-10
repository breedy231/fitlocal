// toLocalDateStr is the browser's "today" for date pickers and report ranges.
// It must follow the device's timezone, not UTC: on a Central evening the UTC
// date is already tomorrow.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toLocalDateStr } from './dates';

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
