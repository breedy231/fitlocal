// One place that turns a logged set into the text the assistant reads, so the
// context block and the history tool cannot disagree. Cardio is stored as one
// set whose `reps` is whole minutes (see ../cardio-minutes.ts) and whose
// `weight_kg` is 0, null, or (old rows) a stray distance. Reading that as
// "30 x 0 lbs" told the model a 30 minute walk was 30 repetitions.
import { CARDIO_PATTERN, kgToLbs, metersToMiles } from 'fitlocal-shared';

export interface SetRow {
  reps: number | null;
  weight_kg: number | null;
  duration_seconds: number | null;
  distance_meters: number | null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function durationDistanceText(row: SetRow, minutes: number | null): string | null {
  const parts: string[] = [];
  if (minutes != null && minutes > 0) parts.push(`${minutes} min`);
  if (row.distance_meters != null && row.distance_meters > 0) {
    parts.push(`${round1(metersToMiles(row.distance_meters))} mi`);
  }
  return parts.length ? parts.join(', ') : null;
}

/** Text for one set of the named exercise, or null when there is nothing worth saying. */
export function describeSet(exerciseName: string, row: SetRow): string | null {
  if (CARDIO_PATTERN.test(exerciseName)) {
    // `reps` wins: the log page and History edit change only `reps`, so
    // `duration_seconds` can be out of date. Never print a weight here.
    let minutes: number | null = null;
    if (row.reps != null && row.reps > 0) minutes = row.reps;
    else if (row.duration_seconds != null && row.duration_seconds > 0) {
      minutes = Math.round(row.duration_seconds / 60);
    }
    return durationDistanceText(row, minutes);
  }
  if (row.reps != null && row.weight_kg != null && row.weight_kg !== 0) {
    // A negative weight is an assisted set; print it as stored.
    return `${row.reps} x ${round1(kgToLbs(row.weight_kg))} lbs`;
  }
  if (row.reps != null) return `${row.reps} reps`;
  const minutes =
    row.duration_seconds != null && row.duration_seconds > 0 ? Math.round(row.duration_seconds / 60) : null;
  return durationDistanceText(row, minutes);
}
