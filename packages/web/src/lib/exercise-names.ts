import { api, ApiError } from '$lib/api';

export interface ExerciseName { id: number; name: string }

/**
 * Read a stored list of exercise ids. Anything that is not a JSON array of
 * positive whole numbers (missing, invalid JSON, wrong shape) counts as empty.
 * Repeated ids are kept once.
 */
export function parseIdList(raw: string | null): number[] {
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  if (!parsed.every(v => typeof v === 'number' && Number.isInteger(v) && v > 0)) return [];
  return [...new Set(parsed as number[])];
}

// The exercise route answers a missing row with 404 and `{ error: 'Not found' }`.
// A 404 from anywhere else (a proxy, a stale deploy) says nothing about the
// exercise, so it must not cost the user an id.
function isDeleted(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 404) return false;
  return typeof err.body === 'object' && err.body !== null && (err.body as { error?: unknown }).error === 'Not found';
}

/**
 * One `{ id, name }` per id, in order. A lookup that fails (dropped connection,
 * server error) is named `Exercise #<id>` so the row stays on screen and can
 * still be removed. A 404 from the exercise route means it was deleted: that id is left out.
 * Never throws.
 */
export async function loadExerciseNames(ids: number[]): Promise<ExerciseName[]> {
  const rows = await Promise.all(ids.map(async (id): Promise<ExerciseName | null> => {
    try {
      const ex = await api<ExerciseName>(`/exercises/${id}`);
      return { id, name: ex.name };
    } catch (err) {
      if (isDeleted(err)) return null;
      return { id, name: `Exercise #${id}` };
    }
  }));
  return rows.filter((r): r is ExerciseName => r !== null);
}
