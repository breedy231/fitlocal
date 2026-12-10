import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKeyedTimers, debounce, persistOnHide, stampWorkoutEnded } from './page-lifecycle';

function fakeTarget() {
  const handlers = new Map<string, Set<() => void>>();
  return {
    visibilityState: 'visible',
    addEventListener: (type: string, fn: () => void) => { (handlers.get(type) ?? handlers.set(type, new Set()).get(type)!).add(fn); },
    removeEventListener: (type: string, fn: () => void) => { handlers.get(type)?.delete(fn); },
    fire: (type: string) => { for (const fn of handlers.get(type) ?? []) fn(); },
  };
}

describe('persistOnHide', () => {
  function setup() {
    const doc = fakeTarget();
    const win = fakeTarget();
    const save = vi.fn();
    const onHidden = vi.fn();
    const cleanup = persistOnHide(save, onHidden, doc as unknown as Document, win as unknown as Window);
    return { doc, win, save, onHidden, cleanup };
  }

  it('saves and stamps when the app is hidden (the only signal on an iOS swipe-kill)', () => {
    const { doc, save, onHidden } = setup();
    doc.visibilityState = 'hidden';
    doc.fire('visibilitychange');
    expect(save).toHaveBeenCalledTimes(1);
    expect(onHidden).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the app becomes visible again', () => {
    const { doc, save, onHidden } = setup();
    doc.fire('visibilitychange');
    expect(save).not.toHaveBeenCalled();
    expect(onHidden).not.toHaveBeenCalled();
  });

  it('beforeunload saves but does not stamp', () => {
    const { win, save, onHidden } = setup();
    win.fire('beforeunload');
    expect(save).toHaveBeenCalledTimes(1);
    expect(onHidden).not.toHaveBeenCalled();
  });

  it('cleanup removes both listeners', () => {
    const { doc, win, save, cleanup } = setup();
    cleanup();
    doc.visibilityState = 'hidden';
    doc.fire('visibilitychange');
    win.fire('beforeunload');
    expect(save).not.toHaveBeenCalled();
  });
});

describe('debounce', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('runs once, after the last call', () => {
    const fn = vi.fn();
    const d = debounce(fn, 500);
    d.call();
    vi.advanceTimersByTime(400);
    d.call();
    vi.advanceTimersByTime(499);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('cancel drops a pending run', () => {
    const fn = vi.fn();
    const d = debounce(fn, 500);
    d.call();
    d.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('stampWorkoutEnded', () => {
  const noon = () => new Date(2026, 0, 2, 12, 0, 0);

  it("PATCHes endedAt with keepalive so it survives backgrounding, for today's workout", () => {
    const request = vi.fn(async () => undefined);
    stampWorkoutEnded('7', '2026-01-02', request, noon);
    expect(request).toHaveBeenCalledWith('/workouts/7', {
      method: 'PATCH', body: JSON.stringify({ endedAt: noon().toISOString() }), keepalive: true,
    });
  });

  // Backgrounding the app on an old /log/<id> used to stamp ended_at = now on
  // that workout, stretching its heart-rate window across days.
  it('does not stamp a workout from an earlier day, or one whose date is not loaded', () => {
    const request = vi.fn(async () => undefined);
    stampWorkoutEnded('7', '2025-12-31', request, noon);
    stampWorkoutEnded('7', '2025-12-25', request, noon);
    stampWorkoutEnded('7', '2026-01-03', request, noon);
    stampWorkoutEnded('7', undefined, request, noon);
    expect(request).not.toHaveBeenCalled();
  });

  // A workout that runs past midnight is dated yesterday; the server decides
  // whether it is still going (canMoveEnd), so the stamp must still be sent.
  it("stamps yesterday's workout so one running past midnight keeps its end time current", () => {
    const request = vi.fn(async () => undefined);
    stampWorkoutEnded('7', '2026-01-01', request, () => new Date(2026, 0, 2, 0, 20, 0));
    expect(request).toHaveBeenCalledTimes(1);
    // Across a month boundary too.
    stampWorkoutEnded('7', '2025-12-31', request, () => new Date(2026, 0, 1, 0, 20, 0));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('"today" is the device\'s local date, not the UTC date', () => {
    const request = vi.fn(async () => undefined);
    // 23:30 local on Jan 2: still Jan 2 here even where UTC has rolled over.
    stampWorkoutEnded('7', '2026-01-02', request, () => new Date(2026, 0, 2, 23, 30, 0));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a workout id and swallows a failed request', async () => {
    const request = vi.fn(async () => { throw new TypeError('Load failed'); });
    stampWorkoutEnded(undefined, '2026-01-02', request, noon);
    expect(request).not.toHaveBeenCalled();
    expect(() => stampWorkoutEnded('7', '2026-01-02', request, noon)).not.toThrow();
    await Promise.resolve();
  });
});

describe('createKeyedTimers', () => {
  // Ticking an exercise's last set schedules its collapse 4 s later. Un-ticking
  // within those 4 s used to leave the timer running, so the card collapsed anyway.
  it('a cancelled timer never fires', () => {
    vi.useFakeTimers();
    try {
      const timers = createKeyedTimers();
      const collapse = vi.fn();
      timers.schedule(1, collapse, 4000);
      vi.advanceTimersByTime(2000);
      timers.cancel(1);
      vi.advanceTimersByTime(10_000);
      expect(collapse).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fires once after the delay, and rescheduling a key replaces its pending run', () => {
    vi.useFakeTimers();
    try {
      const timers = createKeyedTimers();
      const first = vi.fn();
      const second = vi.fn();
      timers.schedule(1, first, 4000);
      vi.advanceTimersByTime(3000);
      timers.schedule(1, second, 4000);
      vi.advanceTimersByTime(3999);
      expect(second).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keys are independent, cancelling an unknown key is harmless, and cancelAll clears the rest', () => {
    vi.useFakeTimers();
    try {
      const timers = createKeyedTimers();
      const a = vi.fn();
      const b = vi.fn();
      const c = vi.fn();
      timers.schedule(1, a, 100);
      timers.schedule(2, b, 100);
      timers.cancel(1);
      timers.cancel(99);
      vi.advanceTimersByTime(100);
      expect(a).not.toHaveBeenCalled();
      expect(b).toHaveBeenCalledTimes(1);
      timers.schedule(3, c, 100);
      timers.cancelAll();
      vi.advanceTimersByTime(1000);
      expect(c).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
