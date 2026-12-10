import { describe, expect, it } from 'vitest';
import { createLatestGuard } from './latest-request';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('createLatestGuard', () => {
  // The generate page: tap Push, then Pull before Push's response is back. If
  // Push's (slower) response lands last it must not replace the Pull workout.
  it('lets only the most recent request apply its response, whatever order they resolve in', async () => {
    const guard = createLatestGuard();
    let shown: string | null = null;
    const load = async (response: Promise<string>) => {
      const isCurrent = guard.begin();
      const value = await response;
      if (isCurrent()) shown = value;
    };
    const push = deferred<string>();
    const pull = deferred<string>();
    const first = load(push.promise);
    const second = load(pull.promise);
    pull.resolve('pull');
    await second;
    expect(shown).toBe('pull');
    push.resolve('push');
    await first;
    expect(shown).toBe('pull');
  });

  it('a lone request is current until another begins', () => {
    const guard = createLatestGuard();
    const a = guard.begin();
    expect(a()).toBe(true);
    const b = guard.begin();
    expect(a()).toBe(false);
    expect(b()).toBe(true);
  });

  it('guards are independent of each other', () => {
    const one = createLatestGuard();
    const two = createLatestGuard();
    const a = one.begin();
    two.begin();
    expect(a()).toBe(true);
  });
});
