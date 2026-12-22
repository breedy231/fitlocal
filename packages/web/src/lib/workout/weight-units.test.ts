import { describe, expect, it } from 'vitest';
import { deloadWeightKg, progressWeightKg, snapKgToPlateGrid } from 'fitlocal-shared';
import { hasWeight, isAssistedExercise, kgToLbs, lbsToKg, parseLbsInput, stepWeightKg } from './weight-units';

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

  // Review regression: the API used to store an "up" suggestion as
  // round(last + 2.5 kg) to 2 decimals. 2.5 kg is 5.51 lb, so 185 lb became
  // 86.41 kg = 190.501 lb, which a loose half-pound tolerance showed as 190.5.
  it('a legacy 2-decimal kg suggestion already in the database still shows on the 2.5 grid', () => {
    expect(kgToLbs(86.41)).toBe(190); // 185 lb + 2.5 kg
    expect(kgToLbs(45.59)).toBe(100); // 95 lb + 2.5 kg
    expect(kgToLbs(63.735)).toBe(140);
    expect(kgToLbs(62.24)).toBe(137.5);
    const jumpsKg = [2.5, 2, 1];
    for (let lbs = 5; lbs <= 500; lbs += 2.5) {
      for (const jump of jumpsKg) {
        const legacyUp = Math.round((lbsToKg(lbs) + jump) * 100) / 100;
        const legacyDeload = Math.round(lbsToKg(lbs) * 0.9 * 100) / 100;
        for (const kg of [legacyUp, legacyDeload]) expect(kgToLbs(kg) % 2.5, `${lbs} lb, jump ${jump}: ${kg} kg`).toBe(0);
      }
    }
  });

  it('every up and deload suggestion from 5 to 500 lb displays on the 2.5 grid, and moves the right way', () => {
    for (let lbs = 5; lbs <= 500; lbs += 2.5) {
      const last = lbsToKg(lbs);
      for (const jump of [2.5, 2, 1]) {
        const up = kgToLbs(progressWeightKg(last, jump));
        expect(up % 2.5, `up from ${lbs} by ${jump} kg shows ${up}`).toBe(0);
        expect(up).toBeGreaterThan(lbs);
        expect(up).toBeLessThanOrEqual(lbs + 7.5);
      }
      const down = kgToLbs(deloadWeightKg(last));
      expect(down % 2.5, `deload from ${lbs} shows ${down}`).toBe(0);
      expect(down).toBeLessThan(lbs);
      expect(down).toBeGreaterThanOrEqual(0);
    }
  });

  it('suggestions from an off-grid typed weight land on the grid too', () => {
    for (const lbs of [12, 8, 3, 1, 22, 101.5]) {
      expect(kgToLbs(progressWeightKg(lbsToKg(lbs), 1)) % 2.5).toBe(0);
      expect(kgToLbs(progressWeightKg(lbsToKg(lbs), 1))).toBeGreaterThan(lbs);
      expect(kgToLbs(deloadWeightKg(lbsToKg(lbs))) % 2.5).toBe(0);
      expect(kgToLbs(deloadWeightKg(lbsToKg(lbs)))).toBeLessThan(lbs);
    }
    expect(kgToLbs(snapKgToPlateGrid(63.735))).toBe(140);
    expect(snapKgToPlateGrid(0)).toBe(0);
  });

  it('a weight imported with the exact lb/kg factor still reads as typed', () => {
    for (const lbs of [12, 8, 22, 46, 232]) expect(kgToLbs(lbs * 0.45359237)).toBe(lbs);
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
  it('stepping a suggestion that is not on the lbs grid starts from the snapped value it shows', () => {
    // 86.41 kg shows 190; +5 must give 195, not 195.5.
    expect(kgToLbs(stepWeightKg(86.41, 5))).toBe(195);
    expect(kgToLbs(stepWeightKg(86.41, -5))).toBe(185);
    expect(stepWeightKg(86.41, 5)).toBeCloseTo(lbsToKg(195), 9);
  });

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

  it('once the weight is negative (an assisted lift) the floor no longer applies', () => {
    expect(kgToLbs(stepWeightKg(lbsToKg(-30), -5))).toBe(-35);
    expect(kgToLbs(stepWeightKg(lbsToKg(-30), 5))).toBe(-25);
    expect(kgToLbs(stepWeightKg(lbsToKg(-2.5), 5))).toBe(2.5);
    expect(kgToLbs(stepWeightKg(-14, -2.5))).toBeLessThan(kgToLbs(-14));
  });

  it('the minus button still never takes zero, empty or a positive weight below 0', () => {
    expect(stepWeightKg(0, -5)).toBe(0);
    expect(stepWeightKg(null, -5)).toBe(0);
    expect(stepWeightKg(lbsToKg(5), -10)).toBe(0);
  });
});

describe('stepWeightKg with allowNegative (assisted exercises)', () => {
  it('goes from 0 or an empty weight to -5 lb', () => {
    expect(kgToLbs(stepWeightKg(0, -5, true))).toBe(-5);
    expect(kgToLbs(stepWeightKg(null, -5, true))).toBe(-5);
    expect(kgToLbs(stepWeightKg(undefined, -5, true))).toBe(-5);
  });

  it('steps from a positive weight below 0 and back up through 0', () => {
    expect(kgToLbs(stepWeightKg(lbsToKg(5), -10, true))).toBe(-5);
    expect(stepWeightKg(lbsToKg(-5), 5, true)).toBe(0);
    expect(kgToLbs(stepWeightKg(lbsToKg(-30), -5, true))).toBe(-35);
  });

  it('without the flag the floor at 0 stays', () => {
    expect(stepWeightKg(0, -5)).toBe(0);
    expect(stepWeightKg(lbsToKg(5), -10)).toBe(0);
    expect(stepWeightKg(0, -5, false)).toBe(0);
  });
});

describe('isAssistedExercise', () => {
  it('is true when the name contains "assisted", any case', () => {
    expect(isAssistedExercise('Assisted Pull-Up')).toBe(true);
    expect(isAssistedExercise('assisted dip')).toBe(true);
    expect(isAssistedExercise('Machine ASSISTED Chin-Up')).toBe(true);
    expect(isAssistedExercise('Assisted-Dip')).toBe(true);
  });

  it('is false for other names, an empty name, null and undefined', () => {
    expect(isAssistedExercise('Pull-Up')).toBe(false);
    expect(isAssistedExercise('Unassisted Pull-Up')).toBe(false);
    expect(isAssistedExercise('Dip')).toBe(false);
    expect(isAssistedExercise('')).toBe(false);
    expect(isAssistedExercise(null)).toBe(false);
    expect(isAssistedExercise(undefined)).toBe(false);
  });
});

describe('hasWeight', () => {
  it('is false for no weight: null, undefined, 0 and NaN', () => {
    expect(hasWeight(null)).toBe(false);
    expect(hasWeight(undefined)).toBe(false);
    expect(hasWeight(0)).toBe(false);
    expect(hasWeight(NaN)).toBe(false);
  });

  it('is true for a positive weight and for an assisted (negative) one', () => {
    expect(hasWeight(20)).toBe(true);
    expect(hasWeight(-14)).toBe(true);
  });

  it('is false for a non-finite number', () => {
    expect(hasWeight(Infinity)).toBe(false);
    expect(hasWeight(-Infinity)).toBe(false);
  });
});
