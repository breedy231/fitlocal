// Unit conversion helpers. The database stores kilograms and meters; the UI
// works in pounds and miles. Convert at the boundary using these helpers
// rather than scattering magic factors across the codebase.

export const LBS_TO_KG = 0.45359237;
export const KG_TO_LBS = 2.2046226218;
export const MILES_TO_METERS = 1609.344;
export const METERS_TO_MILES = 0.0006213711922;

/** Pounds → kilograms. */
export function lbsToKg(lbs: number): number {
  return lbs * LBS_TO_KG;
}

/** Kilograms → pounds. */
export function kgToLbs(kg: number): number {
  return kg * KG_TO_LBS;
}

/** Miles → meters. */
export function milesToMeters(mi: number): number {
  return mi * MILES_TO_METERS;
}

/** Meters → miles. */
export function metersToMiles(m: number): number {
  return m * METERS_TO_MILES;
}

export const CM_PER_INCH = 2.54;
export function inchesToCm(inches: number): number {
  return inches * CM_PER_INCH;
}
export function cmToInches(cm: number): number {
  return cm / CM_PER_INCH;
}

// --- Suggested weights and the plate grid ---
//
// Suggestions are computed in kg but read in lbs, where the smallest plate
// pair is 2.5 lb. A kg step is not a whole number of plate steps (2.5 kg is
// 5.51 lb), so a raw "last + 2.5 kg" lands between plates: 185 lb became
// 190.51 lb. These helpers put every suggested weight on the 2.5 lb grid.
//
// LOG_KG_TO_LBS is the factor the workout log uses to convert typed lbs
// (packages/web/src/lib/workout/weight-units.ts). Snapping with the same
// factor makes a suggestion read back as exactly the lbs value it was snapped to.
export const LOG_KG_TO_LBS = 2.20462;
export const PLATE_STEP_LBS = 2.5;

/** Nearest weight (kg) that is a multiple of 2.5 lb. */
export function snapKgToPlateGrid(kg: number): number {
  if (!(kg > 0)) return 0;
  return (Math.round((kg * LOG_KG_TO_LBS) / PLATE_STEP_LBS) * PLATE_STEP_LBS) / LOG_KG_TO_LBS;
}

/** A progression step up: last + jump, on the plate grid, and always heavier than last. */
export function progressWeightKg(lastKg: number, jumpKg: number): number {
  const lastLbs = lastKg * LOG_KG_TO_LBS;
  let lbs = Math.round(((lastKg + jumpKg) * LOG_KG_TO_LBS) / PLATE_STEP_LBS) * PLATE_STEP_LBS;
  if (lbs <= lastLbs + 1e-6) lbs = (Math.floor((lastLbs + 1e-6) / PLATE_STEP_LBS) + 1) * PLATE_STEP_LBS;
  return lbs / LOG_KG_TO_LBS;
}

/**
 * A deload: last × factor, on the plate grid, and always lighter than last (never below 0).
 * For a negative (assisted) weight a deload means more assistance: the help grows
 * by last / factor - last, on the plate grid, and is always more than last.
 */
export function deloadWeightKg(lastKg: number, factor = 0.9): number {
  if (lastKg < 0) {
    const m = -lastKg;
    return -progressWeightKg(m, m / factor - m);
  }
  if (!(lastKg > 0)) return 0;
  const lastLbs = lastKg * LOG_KG_TO_LBS;
  let lbs = Math.round((lastLbs * factor) / PLATE_STEP_LBS) * PLATE_STEP_LBS;
  if (lbs >= lastLbs - 1e-6) lbs = (Math.ceil((lastLbs - 1e-6) / PLATE_STEP_LBS) - 1) * PLATE_STEP_LBS;
  return Math.max(0, lbs) / LOG_KG_TO_LBS;
}
