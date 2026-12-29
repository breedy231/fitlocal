/**
 * Cardio convention: a cardio set's `reps` holds whole minutes
 * (routes/workout-sessions.ts). The importers use this to fill it from
 * seconds. The floor of 1 is an import rule (a short session is not "0 min");
 * workout-sessions.ts rounds without a floor.
 */
export function cardioMinutesFromSeconds(seconds: number): number {
  return Math.max(1, Math.round(seconds / 60));
}
