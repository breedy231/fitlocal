// Browser lifecycle helpers for the log page.
import { toLocalDateStr } from '$lib/dates';

/**
 * Persist when the app is backgrounded or about to close. `beforeunload` does
 * NOT fire on an iOS PWA swipe-kill, so `visibilitychange` → hidden is the one
 * that matters there; `onHidden` runs only for that event. Returns the cleanup.
 */
export function persistOnHide(save: () => void, onHidden: () => void, doc: Document = document, win: Window = window): () => void {
  const onVisibilityChange = () => {
    if (doc.visibilityState === 'hidden') {
      save();
      onHidden();
    }
  };
  doc.addEventListener('visibilitychange', onVisibilityChange);
  win.addEventListener('beforeunload', save);
  return () => {
    doc.removeEventListener('visibilitychange', onVisibilityChange);
    win.removeEventListener('beforeunload', save);
  };
}

/** Trailing debounce: `call()` restarts the wait, `cancel()` drops a pending run. */
export function debounce(fn: () => void, ms: number): { call: () => void; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    call() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(fn, ms);
    },
    cancel() {
      if (timer) clearTimeout(timer);
    },
  };
}

/**
 * One pending timeout per key. `schedule` replaces the key's pending run,
 * `cancel` drops it. The log page keys the delayed auto-collapse of a finished
 * exercise by exercise id, so un-ticking a set can call it off.
 */
export function createKeyedTimers<K = number>(): { schedule: (key: K, fn: () => void, ms: number) => void; cancel: (key: K) => void; cancelAll: () => void } {
  const timers = new Map<K, ReturnType<typeof setTimeout>>();
  const cancel = (key: K) => {
    const timer = timers.get(key);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(key);
  };
  return {
    schedule(key, fn, ms) {
      cancel(key);
      timers.set(key, setTimeout(() => { timers.delete(key); fn(); }, ms));
    },
    cancel,
    cancelAll() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}

/**
 * Stamp the session end time so HR samples can later be mapped to this
 * workout's window (#68). Fired on visibilitychange→hidden; `keepalive` lets
 * the PATCH survive a backgrounding / PWA swipe-kill (iOS never fires
 * beforeunload for those). Re-firing just overwrites ended_at with the latest
 * leave time, which is the behavior we want. Failures are ignored.
 *
 * Only a workout dated today or yesterday (device-local) is stamped: looking
 * at an old /log/<id> and switching apps must not move that workout's end time
 * to now. Yesterday is let through for a workout running past midnight; the
 * server decides whether it is really still going (canMoveEnd in
 * session-window.ts).
 */
export function stampWorkoutEnded(
  id: string | undefined,
  workoutDate: string | undefined,
  request: (path: string, init: RequestInit) => Promise<unknown>,
  now: () => Date = () => new Date(),
): void {
  if (!id || !workoutDate) return;
  const at = now();
  const yesterday = new Date(at.getFullYear(), at.getMonth(), at.getDate() - 1);
  if (workoutDate !== toLocalDateStr(at) && workoutDate !== toLocalDateStr(yesterday)) return;
  request(`/workouts/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ endedAt: at.toISOString() }),
    keepalive: true,
  }).catch(() => {});
}
