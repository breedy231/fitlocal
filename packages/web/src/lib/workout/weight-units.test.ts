import { describe, expect, it } from 'vitest';
import { kgToLbs, lbsToKg, parseLbsInput, stepWeightKg } from './weight-units';

describe('kgToLbs', () => {
  it('rounds to the nearest 2.5 lbs', () => {
    expect(kgToLbs(100)).toBe(220);
    expect(kgToLbs(61.235)).toBe(135);
    expect(kgToLbs(20)).toBe(45);
    expect(kgToLbs(1)).toBe(2.5);
  });

  it('null, undefined and 0 read as 0', () => {
    expect(kgToLbs(null)).toBe(0);
    expect(kgToLbs(undefined)).toBe(0);
    expect(kgToLbs(0)).toBe(0);
  });

  it('a typed lbs value survives the round trip through kg', () => {
    for (const lbs of [2.5, 45, 135, 137.5, 225, 405]) expect(kgToLbs(lbsToKg(lbs))).toBe(lbs);
  });
});

describe('parseLbsInput', () => {
  it('parses a number and treats junk or empty as 0', () => {
    expect(kgToLbs(parseLbsInput('135'))).toBe(135);
    expect(parseLbsInput('')).toBe(0);
    expect(parseLbsInput('abc')).toBe(0);
  });
});

describe('stepWeightKg', () => {
  it('steps from the displayed (rounded) weight', () => {
    expect(kgToLbs(stepWeightKg(lbsToKg(135), 5))).toBe(140);
    expect(kgToLbs(stepWeightKg(lbsToKg(135), -2.5))).toBe(132.5);
  });

  it('never goes below 0 and starts from 0 when there is no weight', () => {
    expect(stepWeightKg(lbsToKg(5), -10)).toBe(0);
    expect(kgToLbs(stepWeightKg(null, 5))).toBe(5);
  });
});
