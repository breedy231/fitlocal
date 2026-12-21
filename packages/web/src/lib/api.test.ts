import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./toast', () => ({ showToast: vi.fn() }));
vi.mock('./api-cache.svelte', () => ({ invalidateAfterMutation: vi.fn() }));

type Api = typeof import('./api');
let apiMod: Api;
let queue: typeof import('./offline-queue');
let showToast: ReturnType<typeof vi.fn>;
let invalidateAfterMutation: ReturnType<typeof vi.fn>;

// Outside the browser getApiBase() falls back to the dev API.
const BASE = 'http://localhost:3001';

function json(status: number, data: unknown = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.resetModules();
  apiMod = await import('./api');
  queue = await import('./offline-queue');
  showToast = (await import('./toast')).showToast as unknown as ReturnType<typeof vi.fn>;
  invalidateAfterMutation = (await import('./api-cache.svelte')).invalidateAfterMutation as unknown as ReturnType<typeof vi.fn>;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('isNetworkError', () => {
  it.each([
    ['Safari / iOS WebKit', 'Load failed'],
    ['Chrome', 'Failed to fetch'],
    ['Firefox', 'NetworkError when attempting to fetch resource.'],
    ['timeout', 'Network request timed out'],
  ])('%s fetch failure (%s) is a network error', (_engine, message) => {
    expect(apiMod.isNetworkError(new TypeError(message))).toBe(true);
  });

  it('HTTP and parse errors are not network errors while online', () => {
    expect(apiMod.isNetworkError(new Error('API error: 500'))).toBe(false);
    expect(apiMod.isNetworkError(new SyntaxError('Unexpected token <'))).toBe(false);
  });

  it('navigator.onLine === false marks any fetch failure as network', () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(apiMod.isNetworkError(new DOMException('aborted', 'AbortError'))).toBe(true);
  });
});

describe('api() offline writes', () => {
  it('queues a PATCH when WebKit reports "Load failed"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Load failed'); }));

    const result = await apiMod.api('/sets/1', { method: 'PATCH', body: JSON.stringify({ completed: true }) });

    expect(result).toBeUndefined();
    const items = await queue.getQueuedRequests();
    expect(items.map((r) => [r.method, r.path, r.body])).toEqual([['PATCH', '/sets/1', '{"completed":true}']]);
    expect(showToast).toHaveBeenCalledWith('Saved offline — will sync when connected', 'info');
  });

  it('does not queue a POST — throws OfflineError with a toast instead', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Load failed'); }));

    await expect(
      apiMod.api('/sets', { method: 'POST', body: JSON.stringify({ workoutExerciseId: 1 }) })
    ).rejects.toBeInstanceOf(apiMod.OfflineError);

    expect(await queue.getQueueSize()).toBe(0);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining("You're offline"), 'error');
  });

  it('rethrows network errors on reads', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Load failed'); }));

    await expect(apiMod.api('/workouts/1')).rejects.toBeInstanceOf(TypeError);
    expect(await queue.getQueueSize()).toBe(0);
  });

  it('bypasses the HTTP cache so a refetch after a write sees the write', async () => {
    const fetchMock = vi.fn(async () => json(200, { id: 1 }));
    vi.stubGlobal('fetch', fetchMock);

    await apiMod.api('/workouts/1');

    expect(fetchMock).toHaveBeenCalledWith(`${BASE}/workouts/1`, expect.objectContaining({ cache: 'no-store' }));
  });

  it('queues a write behind older queued writes instead of overtaking them', async () => {
    // Left over from a dead signal; the connection is back but no replay has run yet.
    await queue.enqueue('PATCH', '/sets/1', JSON.stringify({ completed: true }));
    await queue.enqueue('PATCH', '/sets/2', JSON.stringify({ completed: true }));
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      sent.push(`${init.method} ${url.replace(BASE, '')} ${init.body}`);
      return json(200);
    }));

    // Sent directly, this would land first and then be overwritten by the replay.
    const result = await apiMod.api('/sets/1', { method: 'PATCH', body: JSON.stringify({ completed: false }) });
    expect(result).toBeUndefined();
    await apiMod.syncOfflineQueue();

    expect(sent).toEqual([
      'PATCH /sets/2 {"completed":true}',
      'PATCH /sets/1 {"completed":false}',
    ]);
    expect(await queue.getQueueSize()).toBe(0);
  });

  it('a write to the same row waits for a slow earlier one, then queues behind it if that failed', async () => {
    let failFirst!: () => void;
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
      sent.push(`${url.replace(BASE, '')} ${init.body}`);
      if (sent.length === 1) {
        // Dead signal: hangs, then fails.
        return new Promise<Response>((_, reject) => { failFirst = () => reject(new TypeError('Load failed')); });
      }
      return Promise.resolve(json(200));
    }));

    const first = apiMod.api('/sets/1', { method: 'PATCH', body: JSON.stringify({ completed: true }) });
    const second = apiMod.api('/sets/1', { method: 'PATCH', body: JSON.stringify({ completed: false }) });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    // The newer write must not go out while the older one is unresolved.
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toHaveLength(1);

    failFirst();
    await Promise.all([first, second]);
    await apiMod.syncOfflineQueue();

    // Both ended up queued (merged, newest value last) and replayed once.
    expect(sent).toEqual(['/sets/1 {"completed":true}', '/sets/1 {"completed":false}']);
    expect(await queue.getQueueSize()).toBe(0);
  });

  it('sends writes directly once the queue is empty', async () => {
    const fetchMock = vi.fn(async () => json(200, { id: 1, completed: true }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await apiMod.api('/sets/1', { method: 'PATCH', body: JSON.stringify({ completed: true }) });

    expect(result).toEqual({ id: 1, completed: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(invalidateAfterMutation).toHaveBeenCalledWith('/sets/1');
  });
});

describe('api() HTTP errors', () => {
  async function failure(res: Response, path = '/profiles', init?: RequestInit): Promise<any> {
    vi.stubGlobal('fetch', vi.fn(async () => res));
    return apiMod.api(path, init).then(
      () => { throw new Error('expected api() to reject'); },
      (err) => err,
    );
  }

  it("carries the server's error sentence, status and parsed body", async () => {
    const body = { error: 'A profile with that name already exists' };
    const err = await failure(json(409, body), '/profiles', { method: 'POST', body: '{}' });

    expect(err).toBeInstanceOf(apiMod.ApiError);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('A profile with that name already exists');
    expect(err.status).toBe(409);
    expect(err.body).toEqual(body);
    expect(apiMod.isNetworkError(err)).toBe(false);
  });

  it('appends string details after the error', async () => {
    const err = await failure(json(400, { error: 'Validation failed', details: ['body.name must not be empty', 'x'] }));

    expect(err.message).toBe('Validation failed: body.name must not be empty; x');
    expect(err.status).toBe(400);
  });

  it('uses the error alone when details is empty or missing', async () => {
    expect((await failure(json(400, { error: 'Nope', details: [] }))).message).toBe('Nope');
    expect((await failure(json(400, { error: 'Nope' }))).message).toBe('Nope');
  });

  it.each([
    ['plain text', () => new Response('Internal Server Error', { status: 500 }), 500, null],
    ['HTML', () => new Response('<html><body>Bad gateway</body></html>', { status: 500, headers: { 'Content-Type': 'text/html' } }), 500, null],
    ['an empty body', () => new Response(null, { status: 404 }), 404, null],
    ['invalid JSON', () => new Response('{"error": "tru', { status: 502, headers: { 'Content-Type': 'application/json' } }), 502, null],
  ])('falls back to "API error: <status>" for %s', async (_name, make, status, body) => {
    const err = await failure(make());

    expect(err).toBeInstanceOf(apiMod.ApiError);
    expect(err.message).toBe(`API error: ${status}`);
    expect(err.status).toBe(status);
    expect(err.body).toBe(body);
  });

  it.each([
    ['a JSON string', 'boom'],
    ['null', null],
    ['an array', ['error']],
    ['an object with no error', { message: 'x' }],
    ['an empty error string', { error: '' }],
    ['a non-string error', { error: 42 }],
    ['details that are not all strings', { error: 'Validation failed', details: ['ok', { path: 'x' }] }],
  ])('falls back to "API error: <status>" when the body is %s', async (_name, body) => {
    const err = await failure(json(400, body));

    expect(err.message).toBe('API error: 400');
    expect(err.body).toEqual(body);
  });

  it('a failed PATCH is not queued and rejects with the server message', async () => {
    const err = await failure(
      json(400, { error: 'Validation failed', details: ['body/reps must be >= 0'] }),
      '/sets/1',
      { method: 'PATCH', body: JSON.stringify({ reps: -1 }) },
    );

    expect(err.message).toBe('Validation failed: body/reps must be >= 0');
    expect(await queue.getQueueSize()).toBe(0);
    expect(invalidateAfterMutation).not.toHaveBeenCalled();
  });
});

describe('syncOfflineQueue', () => {
  it('invalidates caches for synced paths and reports synced and failed separately', async () => {
    await queue.enqueue('PATCH', '/sets/1', JSON.stringify({ completed: true }));
    await queue.enqueue('PATCH', '/sets/2', JSON.stringify({ reps: -1 }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/sets/2') ? json(400) : json(200))));

    const result = await apiMod.syncOfflineQueue();

    expect(result).toMatchObject({ synced: 1, failed: 1, remaining: 0 });
    expect(invalidateAfterMutation).toHaveBeenCalledWith(['/sets/1']);
    expect(showToast).toHaveBeenCalledWith('Synced 1 offline change', 'success');
    expect(showToast).toHaveBeenCalledWith("1 offline change couldn't be saved", 'error');
  });

  it('shares one run (and one toast) between overlapping calls', async () => {
    await queue.enqueue('PATCH', '/sets/1', JSON.stringify({ completed: true }));
    const fetchMock = vi.fn(async () => json(200));
    vi.stubGlobal('fetch', fetchMock);

    await Promise.all([apiMod.syncOfflineQueue(), apiMod.syncOfflineQueue(), apiMod.syncOfflineQueue()]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('does not invalidate or toast when nothing synced', async () => {
    await queue.enqueue('PATCH', '/sets/1', JSON.stringify({ completed: true }));
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));

    expect(await apiMod.syncOfflineQueue()).toMatchObject({ synced: 0, remaining: 1 });
    expect(invalidateAfterMutation).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });
});
