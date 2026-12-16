import { describe, it, expect } from 'vitest';
import { buildBacklogRequest, newBacklogKey, saveBacklog } from './backlog';

describe('newBacklogKey', () => {
  it('fits the server schema (8-64 chars of [A-Za-z0-9_-]) and is different each time', () => {
    const a = newBacklogKey();
    const b = newBacklogKey();
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(b).not.toBe(a);
  });

  it('still produces a valid key without crypto.randomUUID (plain-http dev host)', () => {
    const original = globalThis.crypto.randomUUID;
    // @ts-expect-error simulate an insecure context
    globalThis.crypto.randomUUID = undefined;
    try {
      expect(newBacklogKey()).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    } finally {
      globalThis.crypto.randomUUID = original;
    }
  });
});

describe('buildBacklogRequest', () => {
  it('sends the whole workout in one body, converting lbs to kg at the boundary', () => {
    const body = buildBacklogRequest('2026-01-10', 'key-12345678', [
      { exerciseId: 7, sets: [{ reps: 5, weightLbs: 220.462 }, { reps: 8, weightLbs: 0 }] },
      { exerciseId: 9, sets: [{ reps: 12, weightLbs: 45 }] },
    ]);
    expect(body.date).toBe('2026-01-10');
    expect(body.clientKey).toBe('key-12345678');
    expect(body.exercises.map((e) => e.exerciseId)).toEqual([7, 9]);
    expect(body.exercises[0].sets[0].reps).toBe(5);
    expect(body.exercises[0].sets[0].weightKg).toBeCloseTo(100, 3);
    expect(body.exercises[0].sets[1]).toEqual({ reps: 8, weightKg: 0 });
    expect(body.exercises[1].sets[0].weightKg).toBeCloseTo(20.412, 2);
  });

  it('a cleared or bad number input becomes 0, never NaN; a negative weight is kept', () => {
    const body = buildBacklogRequest('2026-01-10', 'key-12345678', [
      { exerciseId: 1, sets: [{ reps: null, weightLbs: null }, { reps: -3, weightLbs: -10 }, { reps: 7.6, weightLbs: Number.NaN }, { reps: 8, weightLbs: -30 }] },
    ]);
    expect(body.exercises[0].sets).toEqual([
      { reps: 0, weightKg: 0 },
      { reps: 0, weightKg: expect.closeTo(-4.536, 2) },
      { reps: 8, weightKg: 0 },
      { reps: 8, weightKg: expect.closeTo(-13.608, 2) },
    ]);
  });

  it('the same form and key build the same body, so a retry is byte-identical', () => {
    const form = [{ exerciseId: 1, sets: [{ reps: 5, weightLbs: 100 }] }];
    expect(JSON.stringify(buildBacklogRequest('2026-01-10', 'key-12345678', form)))
      .toBe(JSON.stringify(buildBacklogRequest('2026-01-10', 'key-12345678', form)));
  });
});

describe('saveBacklog', () => {
  const body = buildBacklogRequest('2026-01-10', 'key-12345678', [{ exerciseId: 1, sets: [{ reps: 5, weightLbs: 100 }] }]);
  const reply = (status: number, json: unknown) =>
    Promise.resolve(new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } }));
  const deps = (fetchImpl: typeof fetch) => ({ fetch: fetchImpl, apiBase: 'http://x/api', headers: { Authorization: 'Bearer k' } });

  it('posts once to /workouts/backlog with the whole body', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const res = await saveBacklog(body, deps(((url: string, init: RequestInit) => { calls.push({ url, init }); return reply(201, { id: 7, duplicate: false }); }) as typeof fetch));
    expect(res).toEqual({ kind: 'saved', id: 7 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://x/api/workouts/backlog');
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(calls[0].init.body as string)).toEqual(body);
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer k');
  });

  it('a retry the server recognises is "duplicate", not an error', async () => {
    expect(await saveBacklog(body, deps((() => reply(200, { id: 7, duplicate: true })) as typeof fetch))).toEqual({ kind: 'duplicate', id: 7 });
  });

  it('409: already saved and the form was edited since: reports which workout', async () => {
    const res = await saveBacklog(body, deps((() => reply(409, { error: 'This workout was already saved. Open it to make changes.', workoutId: 7 })) as typeof fetch));
    expect(res).toEqual({ kind: 'conflict', id: 7 });
  });

  it('400: a save that can never succeed carries the server message, not "try again"', async () => {
    expect(await saveBacklog(body, deps((() => reply(400, { error: 'A workout cannot be logged for a date in the future.' })) as typeof fetch)))
      .toEqual({ kind: 'rejected', message: 'A workout cannot be logged for a date in the future.' });
    // Schema failures arrive as { error: 'Validation failed', details: [...] }.
    expect(await saveBacklog(body, deps((() => reply(400, { error: 'Validation failed', details: ['/exercises/0/sets must NOT have fewer than 1 items'] })) as typeof fetch)))
      .toEqual({ kind: 'rejected', message: 'Validation failed: /exercises/0/sets must NOT have fewer than 1 items' });
    // A 4xx with no readable body still is not retryable.
    expect(await saveBacklog(body, deps((() => Promise.resolve(new Response('nope', { status: 422 }))) as typeof fetch)))
      .toEqual({ kind: 'rejected', message: 'The server rejected this workout (422).' });
  });

  it('a dropped connection or a 5xx is "unconfirmed": the save may have landed, retrying is safe', async () => {
    // WebKit: "Load failed", Chrome: "Failed to fetch". Match the type, never the text.
    expect(await saveBacklog(body, deps((() => Promise.reject(new TypeError('Load failed'))) as typeof fetch))).toEqual({ kind: 'unconfirmed' });
    expect(await saveBacklog(body, deps((() => reply(502, { error: 'bad gateway' })) as typeof fetch))).toEqual({ kind: 'unconfirmed' });
    expect(await saveBacklog(body, deps((() => reply(429, {})) as typeof fetch))).toEqual({ kind: 'unconfirmed' });
  });
});
