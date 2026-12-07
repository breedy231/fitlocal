import { CARDIO_PATTERN, MOBILITY_PATTERN } from 'fitlocal-shared';

// Treadmill-style cardio gets the Duration / Incline / Distance inputs. \b
// boundaries so "treadmill"/"walking" only match as whole words, and only ever
// applied on top of CARDIO_PATTERN: that pattern already keeps "Walking Lunge"
// a strength exercise, and a treadmill exercise must be cardio in the first
// place. The bare /treadmill|walking/ this replaces sent "Walking Lunge" to the
// treadmill UI with no weight input.
const TREADMILL_PATTERN = /\b(?:treadmill|walking)\b/i;

export function isCardioName(name: string): boolean {
  return CARDIO_PATTERN.test(name);
}

export function isTreadmillName(name: string): boolean {
  return isCardioName(name) && TREADMILL_PATTERN.test(name);
}

// Stretch, mobility and foam-roll moves (MOBILITY_PATTERN, shared with the API).
export function isMobilityName(name: string): boolean {
  return MOBILITY_PATTERN.test(name);
}

// Add Exercise search: mobility moves belong to the warm-up and cool-down, so
// they are left out of results unless the typed query itself is one ("foam
// roll", "stretch"), meaning the lifter is looking for it on purpose.
export function hideMobilityFromSearch<T extends { name: string }>(results: T[], query: string): T[] {
  if (isMobilityName(query)) return results;
  return results.filter((r) => !isMobilityName(r.name));
}
