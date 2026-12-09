// Back-logging a workout from history/new: the request body for
// POST /workouts/backlog and the retry (idempotency) key.

const KG_PER_LB = 1 / 2.20462;

export interface BacklogFormExercise {
  exerciseId: number;
  sets: { reps: number | null; weightLbs: number | null }[];
}

export interface BacklogRequest {
  date: string;
  clientKey: string;
  exercises: { exerciseId: number; sets: { reps: number; weightKg: number }[] }[];
}

/** A fresh key for one form. Sent again unchanged on a retry so the server can spot it. */
export function newBacklogKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // randomUUID needs a secure context; fall back for plain-http dev hosts.
  return `bk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 12)}`;
}

const wholeNumber = (v: unknown): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** UI lbs become kg at the boundary; blank or negative inputs become 0. */
export function buildBacklogRequest(date: string, clientKey: string, exercises: BacklogFormExercise[]): BacklogRequest {
  return {
    date,
    clientKey,
    exercises: exercises.map((ex) => ({
      exerciseId: ex.exerciseId,
      sets: ex.sets.map((set) => {
        const lbs = Number(set.weightLbs);
        return { reps: wholeNumber(set.reps), weightKg: Number.isFinite(lbs) && lbs > 0 ? lbs * KG_PER_LB : 0 };
      }),
    })),
  };
}
