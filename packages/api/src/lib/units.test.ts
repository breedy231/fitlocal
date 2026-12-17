import { describe, it, expect } from 'vitest';
import { lbsToKg, kgToLbs, milesToMeters, metersToMiles, deloadWeightKg } from 'fitlocal-shared';

describe('unit conversions', () => {
  it('converts pounds to kilograms', () => {
    expect(lbsToKg(100)).toBeCloseTo(45.359237, 6);
    expect(lbsToKg(0)).toBe(0);
  });

  it('converts kilograms to pounds', () => {
    expect(kgToLbs(100)).toBeCloseTo(220.46226, 5);
  });

  it('round-trips lbs <-> kg', () => {
    expect(kgToLbs(lbsToKg(185))).toBeCloseTo(185, 6);
  });

  it('converts miles to meters', () => {
    expect(milesToMeters(1)).toBeCloseTo(1609.344, 3);
    expect(milesToMeters(3.1)).toBeCloseTo(4988.966, 2);
  });

  it('converts meters to miles', () => {
    expect(metersToMiles(1609.344)).toBeCloseTo(1, 6);
  });

  it('round-trips miles <-> meters', () => {
    expect(metersToMiles(milesToMeters(5))).toBeCloseTo(5, 6);
  });
});

describe('deloadWeightKg', () => {
  it('positive weights are lighter and on the 2.5 lb grid', () => {
    const lbs = kgToLbs(deloadWeightKg(100, 0.9));
    expect(lbs).toBeLessThan(kgToLbs(100));
    expect(Math.abs(lbs / 2.5 - Math.round(lbs / 2.5))).toBeLessThan(0.01);
    expect(deloadWeightKg(100, 0.9)).toBeCloseTo(lbsToKg(197.5), 2);
  });

  it('zero stays zero', () => {
    expect(deloadWeightKg(0)).toBe(0);
  });

  it('a negative (assisted) weight gets MORE assistance, never less', () => {
    expect(deloadWeightKg(-9)).toBeCloseTo(-10.2058, 3); // 22.5 lb
    expect(deloadWeightKg(-9)).toBeLessThan(-9);
    expect(deloadWeightKg(-14)).toBeCloseTo(-15.8758, 3); // 35 lb
  });

  it('a lower factor adds more assistance', () => {
    expect(deloadWeightKg(-9, 0.8)).toBeCloseTo(-11.34, 2);
    expect(deloadWeightKg(-9, 0.7)).toBeCloseTo(-12.47, 2);
  });

  it('a tiny assistance still gets more help, on the 2.5 lb grid (the next grid point)', () => {
    const w = deloadWeightKg(-1);
    expect(w).toBeLessThan(-1);
    const lbs = kgToLbs(-w);
    expect(Math.abs(lbs / 2.5 - Math.round(lbs / 2.5))).toBeLessThan(0.01);
  });
});
