// The workout is mirrored to localStorage so an iOS swipe-kill or a dead gym
// signal loses nothing. `dirty` tracks sets edited on this device that the
// server hasn't confirmed yet (set id → last local edit, ms since epoch). Reps
// and weight edits only reach the server when a set is toggled or the workout
// finished, so without this a reopen would overwrite them with server data.
//
// `base` holds, per set, the values the server is known to have (as loaded, or
// as last confirmed saved). A save sends only the fields that differ from it.
// The server copy can move on without this page knowing: the Apple Watch
// Shortcut writes a cardio set's minutes and distance after the page loaded,
// and sending every field back would reset them to the stale local values.
import type { LogWorkout, SetData } from './log-types';

const CACHE_PREFIX = 'fitlocal-workout-';

/** The set fields the log page edits and sends on every save. */
export const SET_FIELDS = ['reps', 'weightKg', 'rpe', 'distanceMeters', 'resistance', 'completed'] as const;

export type DirtySets = Record<number, number>;
export type SetValues = Pick<SetData, typeof SET_FIELDS[number]>;
export type SetBaselines = Record<number, SetValues>;

export interface CachedWorkout {
  v: 2;
  workout: LogWorkout;
  dirty: DirtySets;
  /** Server-known values of the dirty sets. Absent in caches written before per-field saves. */
  base?: SetBaselines;
}

type ReadStore = Pick<Storage, 'getItem'>;
type WriteStore = Pick<Storage, 'setItem'>;

export function writeCachedWorkout(id: string, workout: LogWorkout, dirty: DirtySets, base: SetBaselines = {}, storage: WriteStore | undefined = globalThis.localStorage): void {
  // Only dirty sets need a baseline after a reload; the rest are re-read from the server.
  const dirtyBase: SetBaselines = {};
  for (const setId of Object.keys(dirty)) {
    if (base[Number(setId)]) dirtyBase[Number(setId)] = base[Number(setId)];
  }
  const entry: CachedWorkout = { v: 2, workout, dirty, base: dirtyBase };
  try { storage?.setItem(CACHE_PREFIX + id, JSON.stringify(entry)); } catch { /* quota */ }
}

export function readCachedWorkout(id: string, storage: ReadStore | undefined = globalThis.localStorage): CachedWorkout | null {
  try {
    const raw = storage?.getItem(CACHE_PREFIX + id);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.v === 2) return { v: 2, workout: parsed.workout, dirty: parsed.dirty ?? {}, base: parsed.base ?? {} };
    // Older caches stored the bare workout, without dirty tracking.
    return parsed?.exercises ? { v: 2, workout: parsed, dirty: {} } : null;
  } catch { return null; }
}

type SetField = typeof SET_FIELDS[number];

function sameField(f: SetField, a: Partial<SetValues>, b: Partial<SetValues>): boolean {
  return f === 'completed' ? !!a[f] === !!b[f] : (a[f] ?? null) === (b[f] ?? null);
}

export function sameSetValues(a: SetData, b: SetData): boolean {
  return SET_FIELDS.every((f) => sameField(f, a, b));
}

/** A set's editable values, as a baseline snapshot. */
export function setValues(set: SetData): SetValues {
  return { reps: set.reps, weightKg: set.weightKg, rpe: set.rpe, distanceMeters: set.distanceMeters, resistance: set.resistance, completed: !!set.completed };
}

/** The fields of `set` that differ from `base` (what the server does not have yet). */
export function changedFields(set: SetData, base: SetValues): Partial<SetValues> {
  const body: Record<string, unknown> = {};
  for (const f of SET_FIELDS) {
    if (!sameField(f, set, base)) body[f] = f === 'completed' ? !!set.completed : (set[f] ?? null);
  }
  return body as Partial<SetValues>;
}

/** The full PATCH /sets/:id body for a set's current values (used when no baseline is known). */
export function setSaveBody(set: SetData) {
  return { reps: set.reps, weightKg: set.weightKg, rpe: set.rpe, distanceMeters: set.distanceMeters, resistance: set.resistance, completed: !!set.completed };
}

/**
 * Carry local set edits the server never received (made offline, or the app
 * was killed before they were sent) over onto the fresh server copy, in place.
 * With a cached baseline only the fields edited on this device are carried;
 * every other field keeps the server's value. Returns the sets that still
 * differ from the server and need re-sending, and the dirty marks that remain.
 */
export function reapplyLocalEdits(fresh: LogWorkout, cached: CachedWorkout): { unsynced: SetData[]; stillDirty: DirtySets } {
  const localSets = new Map<number, SetData>();
  for (const ex of cached.workout.exercises) {
    for (const s of ex.sets) localSets.set(s.id, s);
  }
  const unsynced: SetData[] = [];
  const stillDirty: DirtySets = {};
  for (const ex of fresh.exercises) {
    for (const s of ex.sets) {
      const editedAt = cached.dirty[s.id];
      const local = localSets.get(s.id);
      if (editedAt == null || !local) continue;
      const base = cached.base?.[s.id];
      const edited = SET_FIELDS.filter((f) => (!base || !sameField(f, local, base)) && !sameField(f, local, s));
      if (edited.length === 0) continue;
      for (const f of edited) (s as any)[f] = local[f];
      stillDirty[s.id] = editedAt;
      unsynced.push(s);
    }
  }
  return { unsynced, stillDirty };
}

/** Normalise a freshly loaded workout: collapse finished exercises, coerce completed to boolean. */
export function initWorkout(w: LogWorkout): void {
  for (const ex of w.exercises) {
    ex.expanded = !ex.sets.every((s) => s.completed);
    for (const s of ex.sets) s.completed = !!s.completed;
  }
}

/**
 * Tracks which sets hold edits the server hasn't confirmed, and saves them.
 * `request` is the API client (a write queued offline resolves undefined);
 * `onChange` fires whenever the dirty marks change so the page can re-cache.
 * `track` records the server-known values of sets as they are loaded or
 * created; `save` sends only what differs from them.
 */
export function createSetSync(
  request: (path: string, init: { method: string; body: string }) => Promise<SetData | undefined>,
  onChange: () => void,
  now: () => number = Date.now,
) {
  let dirty: DirtySets = {};
  let base: SetBaselines = {};
  return {
    get dirty(): DirtySets { return dirty; },
    get base(): SetBaselines { return base; },
    /** Replace the marks and baselines wholesale (after loading from the server or the cache). */
    reset(next: DirtySets, nextBase: SetBaselines = {}): void { dirty = next; base = nextBase; },
    /** Record the current values of sets just received from the server. Sets already tracked are left alone. */
    track(sets: SetData[]): void {
      for (const s of sets) base[s.id] ??= setValues(s);
    },
    mark(set: SetData): void {
      dirty[set.id] = now();
      onChange();
    },
    forget(setId: number): void { delete dirty[setId]; delete base[setId]; },
    isDirty(set: SetData): boolean { return dirty[set.id] != null; },
    /**
     * Save a set: only the fields that differ from what the server is known to
     * have (every field when no baseline is known). Clears its dirty mark once
     * the server has them, unless it was edited again while the request was in
     * flight. A write queued offline resolves undefined, so the set stays dirty
     * and its baseline unmoved until it syncs.
     */
    async save(set: SetData): Promise<void> {
      const sentAt = now();
      const known = base[set.id];
      let body: Partial<SetValues> = known ? changedFields(set, known) : setSaveBody(set);
      // Nothing changed: still a valid write, and it confirms the tick state.
      if (Object.keys(body).length === 0) body = { completed: !!set.completed };
      const saved = await request(`/sets/${set.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      if (saved === undefined) return;
      if (known) base[set.id] = { ...known, ...body };
      if ((dirty[set.id] ?? 0) <= sentAt) {
        delete dirty[set.id];
        onChange();
      }
    },
  };
}
