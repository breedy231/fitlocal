// Weight conversion as the log and history pages show it: the DB stores kg, the
// UI works in lbs. The +/- buttons step in 2.5 lb multiples; a typed weight can
// be any half pound.
//
// The factor is the log page's own 2.20462, not the more precise KG_TO_LBS in
// fitlocal-shared: values saved through this page were converted with it, and
// swapping factors would shift stored weights by a hair. Kept as is on purpose.
export const KG_TO_LBS = 2.20462;

// A stored weight counts as "entered in lbs" when converting it back gives a
// half-pound value to within float error, using either factor a typed weight
// can have been stored with: this page's 2.20462, or the exact 0.45359237 that
// imports and fitlocal-shared use. Kept this tight on purpose: older
// suggestions were stored as kg rounded to 2 decimals, and some of those sit
// a few ten-thousandths of a pound from a half-pound value (86.41 kg is
// 190.501 lb, 34.7 kg is 76.5003 lb). Those were always shown snapped to 2.5.
const TYPED_LBS_TOLERANCE = 1e-6;
const EXACT_LBS_TO_KG = 0.45359237;

function enteredLbs(kg: number): number | null {
  for (const lbs of [kg * KG_TO_LBS, kg / EXACT_LBS_TO_KG]) {
    const half = Math.round(lbs * 2) / 2;
    if (Math.abs(lbs - half) <= TYPED_LBS_TOLERANCE) return half;
  }
  return null;
}

/**
 * kg → lbs for display. A weight the user entered in lbs reads back as
 * entered, to the nearest 0.5 (12 stays 12, not 12.5). Anything else (an older
 * suggestion stored in round kg) snaps to the nearest 2.5, the smallest plate
 * pair. Null, undefined and 0 all read as 0.
 */
export function kgToLbs(kg: number | null | undefined): number {
  if (!kg) return 0;
  return enteredLbs(kg) ?? Math.round((kg * KG_TO_LBS) / 2.5) * 2.5;
}

/** lbs → kg, unrounded. */
export function lbsToKg(lbs: number): number {
  return lbs / KG_TO_LBS;
}

/** Weight typed into an input: anything unparseable is 0. */
export function parseLbsInput(lbsStr: string): number {
  return lbsToKg(parseFloat(lbsStr) || 0);
}

/**
 * True for an assisted exercise ("Assisted Pull-Up", "Machine ASSISTED Chin-Up"):
 * its weight is stored negative (-14 kg = 14 kg of help), so only these get a
 * minus button that goes below 0. Whole word, like the API's classifier in
 * progression.ts, so "Unassisted Pull-Up" is not one.
 */
export function isAssistedExercise(name: string | null | undefined): boolean {
  return /\bassisted\b/i.test(name ?? '');
}

/**
 * Step a kg weight by a number of lbs (from the displayed, rounded value). By
 * default a zero, empty or positive weight never steps below 0. Once the weight
 * is negative (an assisted lift, -30 lb = 30 lb of help) there is no floor: it
 * can go further negative, or step up through 0. With `allowNegative` (assisted
 * exercises only, see isAssistedExercise) there is no floor at all, so 0 minus
 * 5 gives -5 lb.
 */
export function stepWeightKg(kg: number | null | undefined, deltaLbs: number, allowNegative = false): number {
  const current = kgToLbs(kg);
  return lbsToKg((allowNegative || current < 0) ? current + deltaLbs : Math.max(0, current + deltaLbs));
}

/** A weight worth showing: any non-zero value, so an assisted (negative) weight is included. */
export function hasWeight(kg: number | null | undefined): kg is number {
  return typeof kg === 'number' && Number.isFinite(kg) && kg !== 0;
}
