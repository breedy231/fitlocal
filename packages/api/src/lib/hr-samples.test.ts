import { describe, it, expect } from 'vitest';
import { coerceBpm, coerceMs, parseSamples, downsample, DOWNSAMPLE_MS, type ParsedSample } from './hr-samples.js';

const T0 = Date.parse('2026-12-10T15:00:00Z');
const iso = (offsetSec: number) => new Date(T0 + offsetSec * 1000).toISOString();

describe('coerceBpm', () => {
  it('rounds numbers', () => {
    expect(coerceBpm(145)).toBe(145);
    expect(coerceBpm(145.6)).toBe(146);
    expect(coerceBpm(145.4)).toBe(145);
  });

  it('reads a number out of a string with units', () => {
    expect(coerceBpm('145 count/min')).toBe(145);
    expect(coerceBpm('145 bpm')).toBe(145);
    expect(coerceBpm('145.0')).toBe(145);
    expect(coerceBpm('  72  ')).toBe(72);
  });

  it('returns null for non-finite numbers', () => {
    expect(coerceBpm(NaN)).toBeNull();
    expect(coerceBpm(Infinity)).toBeNull();
    expect(coerceBpm(-Infinity)).toBeNull();
  });

  it('returns null for things that are not a bpm', () => {
    expect(coerceBpm({})).toBeNull();
    expect(coerceBpm({ bpm: 80 })).toBeNull();
    expect(coerceBpm(null)).toBeNull();
    expect(coerceBpm(undefined)).toBeNull();
    expect(coerceBpm('')).toBeNull();
    expect(coerceBpm('abc')).toBeNull();
    expect(coerceBpm('.')).toBeNull();
  });

  // Documents that the sign is kept; parseSamples drops
  // anything <= 0 so a negative never reaches storage.
  it('keeps the sign of a negative string (parseSamples drops it later)', () => {
    expect(coerceBpm('-5')).toBe(-5);
  });

  it('reads only the first number group of "120-130"', () => {
    expect(coerceBpm('120-130')).toBe(120);
  });

  it.each(['1.2.3', '1..2', '-1.2.3', 'v1.2.3', '145..', '1.2.3 bpm'])('returns null for a malformed number like "%s"', (s) => {
    expect(coerceBpm(s)).toBeNull();
  });

  it('skips a malformed token and takes the first well-formed number after it', () => {
    expect(coerceBpm('1.2.3 145')).toBe(145);
  });

  it('accepts a number with a trailing period or a leading decimal point', () => {
    expect(coerceBpm('145.')).toBe(145);
    expect(coerceBpm('145 bpm.')).toBe(145);
    expect(coerceBpm('.5')).toBe(1);
    expect(coerceBpm('72.5')).toBe(73);
  });
});

describe('coerceMs', () => {
  it('treats numbers at or below 1e12 as epoch seconds', () => {
    expect(coerceMs(1_765_378_800)).toBe(1_765_378_800_000);
  });

  it('treats numbers above 1e12 as epoch milliseconds', () => {
    expect(coerceMs(1_765_378_800_000)).toBe(1_765_378_800_000);
  });

  it('puts the cut exactly at 1e12', () => {
    expect(coerceMs(1e12)).toBe(1e15); // not > 1e12, so seconds
    expect(coerceMs(1e12 + 1)).toBe(1e12 + 1);
  });

  it('reads digit-only strings the same way', () => {
    expect(coerceMs('1765378800')).toBe(1_765_378_800_000);
    expect(coerceMs('1765378800000')).toBe(1_765_378_800_000);
    expect(coerceMs('  1765378800  ')).toBe(1_765_378_800_000);
  });

  it('parses ISO strings', () => {
    expect(coerceMs('2026-12-10T15:00:00Z')).toBe(T0);
    expect(coerceMs('2026-12-10T10:00:00-05:00')).toBe(T0);
  });

  it('returns null for garbage', () => {
    expect(coerceMs('not a time')).toBeNull();
    expect(coerceMs('')).toBeNull();
    expect(coerceMs(NaN)).toBeNull();
    expect(coerceMs(Infinity)).toBeNull();
    expect(coerceMs(null)).toBeNull();
    expect(coerceMs({})).toBeNull();
  });
});

describe('parseSamples', () => {
  it('parses a CSV string, skipping blank lines, CRLF endings and lines with no comma', () => {
    const csv = `${iso(0)},100\r\n\r\nno comma here\r\n${iso(5)}, 110 \r\n   \r\n`;
    expect(parseSamples(csv)).toEqual([
      { ms: T0, iso: iso(0), bpm: 100 },
      { ms: T0 + 5000, iso: iso(5), bpm: 110 },
    ]);
  });

  it('splits a CSV line on the first comma only', () => {
    // "<time>,<bpm>" where bpm carries a trailing unit and extra commas.
    expect(parseSamples(`${iso(0)},100 bpm, extra`)).toEqual([{ ms: T0, iso: iso(0), bpm: 100 }]);
  });

  it.each(['t', 'date', 'startDate', 'start', 'time', 'timestamp'])('accepts "%s" as the time key', (key) => {
    expect(parseSamples([{ [key]: iso(0), bpm: 90 }])).toEqual([{ ms: T0, iso: iso(0), bpm: 90 }]);
  });

  it.each(['bpm', 'value', 'count', 'heartRate', 'hr'])('accepts "%s" as the bpm key', (key) => {
    expect(parseSamples([{ t: iso(0), [key]: 90 }])).toEqual([{ ms: T0, iso: iso(0), bpm: 90 }]);
  });

  it('accepts an array of "time,bpm" strings', () => {
    expect(parseSamples([`${iso(0)},100`, `${iso(5)}, 105`, 'no comma'])).toEqual([
      { ms: T0, iso: iso(0), bpm: 100 },
      { ms: T0 + 5000, iso: iso(5), bpm: 105 },
    ]);
  });

  it('unwraps { samples } holding a string or an array', () => {
    const expected = [{ ms: T0, iso: iso(0), bpm: 100 }];
    expect(parseSamples({ samples: `${iso(0)},100` })).toEqual(expected);
    expect(parseSamples({ samples: [{ t: iso(0), bpm: 100 }] })).toEqual(expected);
  });

  it('skips null and undefined entries and non-object, non-string entries', () => {
    expect(parseSamples([null, undefined, 42, { t: iso(0), bpm: 100 }])).toEqual([{ ms: T0, iso: iso(0), bpm: 100 }]);
  });

  it('drops bpm of 0, negative, and above 300; keeps 1 and 300', () => {
    const out = parseSamples([
      { t: iso(0), bpm: 0 },
      { t: iso(1), bpm: -50 },
      { t: iso(2), bpm: 301 },
      { t: iso(3), bpm: 1 },
      { t: iso(4), bpm: 300 },
    ]);
    expect(out.map((s) => s.bpm)).toEqual([1, 300]);
  });

  it('drops rows whose time or bpm cannot be read', () => {
    const out = parseSamples([
      { t: 'garbage', bpm: 100 },
      { t: iso(0), bpm: 'abc' },
      { bpm: 100 },
      { t: iso(1) },
      { t: iso(2), bpm: 100 },
    ]);
    expect(out).toEqual([{ ms: T0 + 2000, iso: iso(2), bpm: 100 }]);
  });

  it('drops a row with a malformed bpm and keeps the others', () => {
    const out = parseSamples([
      { t: iso(0), bpm: 100 },
      { t: iso(1), bpm: '1.2.3' },
      { t: iso(2), bpm: '1..2' },
      { t: iso(3), bpm: '110 bpm' },
    ]);
    expect(out).toEqual([
      { ms: T0, iso: iso(0), bpm: 100 },
      { ms: T0 + 3000, iso: iso(3), bpm: 110 },
    ]);
  });

  it('sorts by time when the input is out of order', () => {
    const out = parseSamples([
      { t: iso(10), bpm: 3 },
      { t: iso(0), bpm: 1 },
      { t: iso(5), bpm: 2 },
    ]);
    expect(out.map((s) => s.bpm)).toEqual([1, 2, 3]);
  });

  it('sets iso to the ISO form of ms, including for epoch-second input', () => {
    const [s] = parseSamples([{ t: T0 / 1000, bpm: 88 }]);
    expect(s.ms).toBe(T0);
    expect(s.iso).toBe(new Date(s.ms).toISOString());
  });

  it('returns [] for input of an unsupported shape', () => {
    expect(parseSamples(null)).toEqual([]);
    expect(parseSamples(undefined)).toEqual([]);
    expect(parseSamples(42)).toEqual([]);
    expect(parseSamples({})).toEqual([]);
    expect(parseSamples('')).toEqual([]);
    expect(parseSamples([])).toEqual([]);
  });
});

describe('downsample', () => {
  const at = (ms: number): ParsedSample => ({ ms, iso: new Date(ms).toISOString(), bpm: 100 });

  it('returns [] for empty input', () => {
    expect(downsample([])).toEqual([]);
  });

  it('keeps the first sample of each window', () => {
    const samples = [at(0), at(3000), at(6000), at(9000), at(10_000), at(12_000), at(20_000)];
    expect(downsample(samples).map((s) => s.ms)).toEqual([0, 10_000, 20_000]);
  });

  it('keeps a sample exactly DOWNSAMPLE_MS after the last kept one', () => {
    expect(downsample([at(0), at(DOWNSAMPLE_MS)]).map((s) => s.ms)).toEqual([0, DOWNSAMPLE_MS]);
  });

  it('drops a sample 1 ms short of DOWNSAMPLE_MS', () => {
    expect(downsample([at(0), at(DOWNSAMPLE_MS - 1)]).map((s) => s.ms)).toEqual([0]);
  });

  it('measures the window from the last KEPT sample, not the last seen one', () => {
    // 0 kept; 6000 dropped; 12000 is 12 s after 0 so it is kept.
    expect(downsample([at(0), at(6000), at(12_000)]).map((s) => s.ms)).toEqual([0, 12_000]);
  });

  it('always keeps the first sample', () => {
    expect(downsample([at(5)]).map((s) => s.ms)).toEqual([5]);
  });
});
