// The history edit page's PATCH /sets/:id body, and its distance box.
//
// The server ignores `distanceMeters: null` on a set measured by the Apple
// Watch, because that null is usually a stale blank from the log page. Here
// the user is correcting a logged workout, so emptying the box is deliberate:
// it is sent as `clearDistance: true`.
const METERS_PER_MILE = 1609.344;

export interface EditableSet {
  reps?: number | null;
  weightKg?: number | null;
  rpe?: number | null;
  durationSeconds?: number | null;
  distanceMeters?: number | null;
  resistance?: number | null;
  /** The user emptied a distance box that held a value. */
  distanceCleared?: boolean;
}

/** Apply the distance box (miles) to the set; an empty or unparseable box clears it. */
export function setDistanceMiles(set: EditableSet, milesStr: string): void {
  const mi = parseFloat(milesStr);
  if (isNaN(mi)) {
    if (set.distanceMeters != null) set.distanceCleared = true;
    set.distanceMeters = null;
  } else {
    set.distanceMeters = Math.round(mi * METERS_PER_MILE);
    set.distanceCleared = false;
  }
}

export function editSetBody(set: EditableSet) {
  return {
    reps: set.reps,
    weightKg: set.weightKg,
    rpe: set.rpe,
    durationSeconds: set.durationSeconds,
    distanceMeters: set.distanceMeters,
    resistance: set.resistance,
    ...(set.distanceCleared && set.distanceMeters == null ? { clearDistance: true } : {}),
  };
}
