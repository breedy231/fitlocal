// Weight conversion as the log page shows it: the DB stores kg, the UI works in
// lbs rounded to the nearest 2.5 (the smallest plate pair).
//
// The factor is the log page's own 2.20462, not the more precise KG_TO_LBS in
// fitlocal-shared: values saved through this page were converted with it, and
// swapping factors would shift stored weights by a hair. Kept as is on purpose.
export const KG_TO_LBS = 2.20462;

/** kg → lbs, rounded to the nearest 2.5. Null, undefined and 0 all read as 0. */
export function kgToLbs(kg: number | null | undefined): number {
  if (!kg) return 0;
  return Math.round((kg * KG_TO_LBS) / 2.5) * 2.5;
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
