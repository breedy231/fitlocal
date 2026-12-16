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

/** UI lbs become kg at the boundary; blank inputs become 0; negative is an assisted lift. */
export function buildBacklogRequest(date: string, clientKey: string, exercises: BacklogFormExercise[]): BacklogRequest {
  return {
    date,
    clientKey,
    exercises: exercises.map((ex) => ({
      exerciseId: ex.exerciseId,
      sets: ex.sets.map((set) => {
        const lbs = Number(set.weightLbs);
        return { reps: wholeNumber(set.reps), weightKg: Number.isFinite(lbs) ? lbs * KG_PER_LB : 0 };
      }),
    })),
  };
}

export type BacklogSaveResult =
  /** Stored by this request. */
  | { kind: 'saved'; id: number }
  /** An earlier attempt with this key and this exact body already stored it. */
  | { kind: 'duplicate'; id: number }
  /** An earlier attempt stored it, and the form was edited since: open workout `id` to change it. */
  | { kind: 'conflict'; id: number }
  /** The server will never accept this body (4xx). Retrying unchanged cannot work. */
  | { kind: 'rejected'; message: string }
  /** No usable reply (dropped connection, 5xx, 429). It may or may not have been stored; the same key makes a retry safe. */
  | { kind: 'unconfirmed' };

export interface BacklogSaveDeps {
  fetch: typeof fetch;
  apiBase: string;
  headers: Record<string, string>;
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const data: unknown = await res.json();
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * One POST /workouts/backlog. Never throws: every outcome is a result the page
 * can explain. Unlike the shared api() helper it reads error bodies, because
 * "retry" and "fix the form" need different messages.
 */
export async function saveBacklog(body: BacklogRequest, deps: BacklogSaveDeps): Promise<BacklogSaveResult> {
  let res: Response;
  try {
    res = await deps.fetch(`${deps.apiBase}/workouts/backlog`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...deps.headers },
      body: JSON.stringify(body),
    });
  } catch {
    // fetch() rejects only when no reply arrived. The request may still have landed.
    return { kind: 'unconfirmed' };
  }

  if (res.status >= 500 || res.status === 429 || res.status === 408) return { kind: 'unconfirmed' };

  const data = await readJson(res);
  if (res.ok) {
    const id = Number(data?.id);
    if (!Number.isInteger(id)) return { kind: 'unconfirmed' };
    return data?.duplicate ? { kind: 'duplicate', id } : { kind: 'saved', id };
  }
  if (res.status === 409 && Number.isInteger(Number(data?.workoutId))) return { kind: 'conflict', id: Number(data!.workoutId) };

  const error = typeof data?.error === 'string' ? data.error : null;
  const details = Array.isArray(data?.details) ? (data.details as unknown[]).filter((d) => typeof d === 'string').join('; ') : '';
  if (!error) return { kind: 'rejected', message: `The server rejected this workout (${res.status}).` };
  return { kind: 'rejected', message: details ? `${error}: ${details}` : error };
}
