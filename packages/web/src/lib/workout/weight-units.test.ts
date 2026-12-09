import { describe, expect, it } from 'vitest';
import { kgToLbs, lbsToKg, parseLbsInput, stepWeightKg } from './weight-units';

describe('kgToLbs', () => {
  it('rounds to the nearest 2.5 lbs', () => {
    expect(kgToLbs(100)).toBe(220);
    expect(kgToLbs(61.235)).toBe(135);
    expect(kgToLbs(20)).toBe(45);
    expect(kgToLbs(1)).toBe(2.5);
  });

  // A weight typed off the 2.5 lb grid was stored correctly but re-rendered
  // snapped to the grid: 12 → 12.5, 8 → 7.5, 3 → 2.5, 1 → 0.
  it('shows a typed off-grid weight as typed, to the nearest 0.5 lb', () => {
    for (const lbs of [12, 8, 3, 1, 0.5, 17.5, 22, 46, 101.5, 232]) expect(kgToLbs(lbsToKg(lbs))).toBe(lbs);
  });

  it('still shows it as typed after the API rounds kg to 2 decimals', () => {
    const stored = (lbs: number) => Math.round(lbsToKg(lbs) * 100) / 100;
    for (const lbs of [12, 8, 3, 1, 22, 135, 137.5]) expect(kgToLbs(stored(lbs))).toBe(lbs);
  });

  it('a weight that is not a typed lbs value (a kg-step suggestion) still snaps to 2.5', () => {
    expect(kgToLbs(63.735)).toBe(140); // 135 lb + a 2.5 kg jump = 140.51 lb
    expect(kgToLbs(62.24)).toBe(137.5); // 137.21 lb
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
  it('steps an off-grid typed weight from the value shown', () => {
    expect(kgToLbs(stepWeightKg(lbsToKg(12), 5))).toBe(17);
    expect(kgToLbs(stepWeightKg(lbsToKg(12), -5))).toBe(7);
  });

  it('steps from the displayed (rounded) weight', () => {
    expect(kgToLbs(stepWeightKg(lbsToKg(135), 5))).toBe(140);
    expect(kgToLbs(stepWeightKg(lbsToKg(135), -2.5))).toBe(132.5);
  });

  it('never goes below 0 and starts from 0 when there is no weight', () => {
    expect(stepWeightKg(lbsToKg(5), -10)).toBe(0);
    expect(kgToLbs(stepWeightKg(null, 5))).toBe(5);
  });
});
