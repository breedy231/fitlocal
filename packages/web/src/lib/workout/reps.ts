/**
 * Parse a reps input into a whole number of 0 or more.
 * Blank, non-numeric and negative text give 0; "7.9" gives 7 (like parseInt).
 * The API rejects negative reps with a 400 (`minimum: 0` in routes/sets.ts).
 */
export function parseReps(value: string): number {
  return Math.max(0, parseInt(value, 10) || 0);
}
