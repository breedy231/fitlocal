import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debounce, persistOnHide, stampWorkoutEnded } from './page-lifecycle';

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
  it('PATCHes endedAt with keepalive so it survives backgrounding', () => {
    const request = vi.fn(async () => undefined);
    stampWorkoutEnded('7', request, () => '2026-01-02T18:00:00.000Z');
    expect(request).toHaveBeenCalledWith('/workouts/7', {
      method: 'PATCH', body: JSON.stringify({ endedAt: '2026-01-02T18:00:00.000Z' }), keepalive: true,
    });
  });

  it('does nothing without a workout id and swallows a failed request', async () => {
    const request = vi.fn(async () => { throw new TypeError('Load failed'); });
    stampWorkoutEnded(undefined, request);
    expect(request).not.toHaveBeenCalled();
    expect(() => stampWorkoutEnded('7', request)).not.toThrow();
    await Promise.resolve();
  });
});
