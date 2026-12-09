// Weight conversion as the log and history pages show it: the DB stores kg, the
// UI works in lbs. The +/- buttons step in 2.5 lb multiples; a typed weight can
// be any half pound.
//
// The factor is the log page's own 2.20462, not the more precise KG_TO_LBS in
// fitlocal-shared: values saved through this page were converted with it, and
// swapping factors would shift stored weights by a hair. Kept as is on purpose.
export const KG_TO_LBS = 2.20462;

// A weight within this many kg of a half-pound value is one the user typed in
// lbs: the conversion is exact to float precision, and the API's progression
// code rounds kg to 2 decimals (at most 0.005 kg off).
const TYPED_LBS_TOLERANCE_KG = 0.00501;

/**
 * kg → lbs for display. A weight the user typed in lbs reads back as typed, to
 * the nearest 0.5 (12 stays 12, not 12.5). Anything else (a suggestion built
 * from a kg step, e.g. 135 lb + 2.5 kg = 140.51 lb) snaps to the nearest 2.5,
 * the smallest plate pair. Null, undefined and 0 all read as 0.
 */
export function kgToLbs(kg: number | null | undefined): number {
  if (!kg) return 0;
  const lbs = kg * KG_TO_LBS;
  const half = Math.round(lbs * 2) / 2;
  if (Math.abs(kg - half / KG_TO_LBS) <= TYPED_LBS_TOLERANCE_KG) return half;
  return Math.round(lbs / 2.5) * 2.5;
}

/** lbs → kg, unrounded. */
export function lbsToKg(lbs: number): number {
  return lbs / KG_TO_LBS;
}

/** Weight typed into an input: anything unparseable is 0. */
export function parseLbsInput(lbsStr: string): number {
  return lbsToKg(parseFloat(lbsStr) || 0);
}

/** Step a kg weight by a number of lbs (from the displayed, rounded value), never below 0. */
export function stepWeightKg(kg: number | null | undefined, deltaLbs: number): number {
  return lbsToKg(Math.max(0, kgToLbs(kg) + deltaLbs));
}
