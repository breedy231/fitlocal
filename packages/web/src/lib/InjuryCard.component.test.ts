// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, within } from '@testing-library/svelte';
import type { InjuryRestriction } from 'fitlocal-shared';
import InjuryCard from './InjuryCard.svelte';

// Only `api` is replaced; ApiError stays the real class.
const apiMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/api', async (orig) => ({ ...(await orig<typeof import('$lib/api')>()), api: apiMock }));
vi.mock('$lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('$app/env', () => ({ browser: true }));

import { ApiError } from '$lib/api';

const NAMES: Record<number, string> = { 11: 'Bench Press', 22: 'Squat', 33: 'Row', 44: 'Curl' };

const injury = (over: Partial<InjuryRestriction> = {}): InjuryRestriction => ({
  id: 1, label: 'Neck', notes: null, avoidPatterns: [], avoidMuscles: [],
  avoidExerciseIds: [11, 22], allowExerciseIds: [44], startedAt: '2026-12-01T00:00:00Z',
  ...over,
} as InjuryRestriction);

let lookup: Record<number, 'ok' | 'fail' | 404> = {};
/** What GET /injury answers; a function so a test can change it between requests. */
let injuryReply: () => unknown;
let putBodies: any[] = [];

beforeEach(() => {
  apiMock.mockReset();
  lookup = {};
  putBodies = [];
  injuryReply = () => injury();
  apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
    const m = path.match(/^\/exercises\/(\d+)$/);
    if (m) {
      const id = Number(m[1]);
      const how = lookup[id] ?? 'ok';
      if (how === 'fail') throw new TypeError('Load failed');
      if (how === 404) throw new ApiError('Not found', 404, { error: 'Not found' });
      return { id, name: NAMES[id] };
    }
    if (path === '/injury' && options?.method === 'PUT') {
      putBodies.push(JSON.parse(String(options.body)));
      return injury({ ...putBodies.at(-1) });
    }
    if (path === '/injury' && options?.method === 'DELETE') return undefined;
    if (path === '/injury') return injuryReply();
    if (path === '/injury/preview') return { excluded: [] };
    if (path.startsWith('/exercises/search')) return [{ id: 33, name: NAMES[33] }];
    throw new Error(`unexpected request: ${path}`);
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const saveButton = () => screen.getByRole('button', { name: /Update Restrictions|Save Restrictions/ });
const removeFor = (name: string) => within(screen.getByText(name).parentElement as HTMLElement).getByText('Remove');

describe('InjuryCard: every lookup works (same as before)', () => {
  it('shows the stored lists by name', async () => {
    render(InjuryCard);
    expect(await screen.findByText('Bench Press')).toBeTruthy();
    expect(screen.getByText('Squat')).toBeTruthy();
    expect(screen.getByText('Curl')).toBeTruthy();
  });

  it('saves the same ids after a remove and an add', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(InjuryCard);
    await screen.findByText('Bench Press');
    await fireEvent.click(removeFor('Squat'));
    await fireEvent.input(screen.getByPlaceholderText(/Search exercises to avoid/), { target: { value: 'row' } });
    await vi.advanceTimersByTimeAsync(300);
    await fireEvent.click(await screen.findByText('Avoid'));
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0].avoidExerciseIds).toEqual([11, 33]);
    expect(putBodies[0].allowExerciseIds).toEqual([44]);
  });

  it('asks before clearing, and does nothing if the answer is no', async () => {
    const confirmMock = vi.fn(() => false);
    vi.stubGlobal('confirm', confirmMock);
    render(InjuryCard);
    await screen.findByText('Bench Press');
    await fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(apiMock.mock.calls.some(([p, o]) => p === '/injury' && o?.method === 'DELETE')).toBe(false);
  });

  it('clears after a yes', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    render(InjuryCard);
    await screen.findByText('Bench Press');
    await fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await vi.waitFor(() => expect(apiMock.mock.calls.some(([p, o]) => p === '/injury' && o?.method === 'DELETE')).toBe(true));
    await vi.waitFor(() => expect(screen.queryByText('Bench Press')).toBeNull());
  });

  it('an answer of null shows the empty form', async () => {
    injuryReply = () => null;
    render(InjuryCard);
    expect(await screen.findByPlaceholderText(/Injury \(e\.g\./)).toBeTruthy();
    expect(screen.queryByText(/Couldn't load/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save Restrictions' })).toBeTruthy();
  });
});

describe('InjuryCard: lookups that cannot be answered', () => {
  it('keeps a failed id in the avoid list when "Update Restrictions" saves', async () => {
    lookup[22] = 'fail';
    render(InjuryCard);
    await screen.findByText('Bench Press');
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0].avoidExerciseIds).toEqual([11, 22]);
  });

  it('shows "Exercise #22" for it, and the row can be removed', async () => {
    lookup[22] = 'fail';
    render(InjuryCard);
    await screen.findByText('Exercise #22');
    await fireEvent.click(removeFor('Exercise #22'));
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0].avoidExerciseIds).toEqual([11]);
  });

  it('keeps a failed id in the allow list too', async () => {
    lookup[44] = 'fail';
    render(InjuryCard);
    await screen.findByText('Bench Press');
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0].allowExerciseIds).toEqual([44]);
  });

  it('leaves out a deleted exercise (404), and the next save drops it', async () => {
    lookup[22] = 404;
    render(InjuryCard);
    await screen.findByText('Bench Press');
    expect(screen.queryByText(/Exercise #22/)).toBeNull();
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0].avoidExerciseIds).toEqual([11]);
  });

  it('keeps Save disabled until the lists have loaded', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
      if (/^\/exercises\/\d+$/.test(path)) await gate;
      return base(path, options);
    });
    render(InjuryCard);
    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledWith('/exercises/11'));
    const early = screen.queryByRole('button', { name: /Update Restrictions|Save Restrictions/ }) as HTMLButtonElement | null;
    expect(early === null || early.disabled).toBe(true);
    release();
    await screen.findByText('Bench Press');
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('InjuryCard: GET /injury fails', () => {
  it('shows an error and a Try again button, not the form', async () => {
    injuryReply = () => { throw new TypeError('Load failed'); };
    render(InjuryCard);
    expect(await screen.findByText("Couldn't load your injury settings.")).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Injury \(e\.g\./)).toBeNull();
    expect(screen.queryByRole('button', { name: /Restrictions/ })).toBeNull();
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry.className).toMatch(/min-h-\[(44|48)px\]/);
  });

  it('Try again loads the stored injury', async () => {
    let fails = true;
    injuryReply = () => { if (fails) throw new TypeError('Load failed'); return injury(); };
    render(InjuryCard);
    await fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    // Still failing: stays on the error.
    expect(await screen.findByText("Couldn't load your injury settings.")).toBeTruthy();
    fails = false;
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Bench Press')).toBeTruthy();
    expect(screen.queryByText(/Couldn't load/)).toBeNull();
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0].avoidExerciseIds).toEqual([11, 22]);
  });
});

describe('InjuryCard: the search list matches the box', () => {
  /** Answers each /exercises/search request only when the test says so, keyed by query. */
  function holdSearches() {
    const pending = new Map<string, (rows: { id: number; name: string }[]) => void>();
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((path: string, options?: RequestInit) => {
      if (path.startsWith('/exercises/search')) {
        const q = decodeURIComponent(path.split('q=')[1]);
        return new Promise(resolve => pending.set(q, resolve));
      }
      return base(path, options);
    });
    return pending;
  }
  const box = () => screen.getByPlaceholderText(/Search exercises to avoid/);
  async function typeAndSend(text: string) {
    await fireEvent.input(box(), { target: { value: text } });
    await vi.advanceTimersByTimeAsync(300);
  }

  it('keeps the newer results when the older answer arrives last', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(InjuryCard);
    await screen.findByText('Bench Press');
    const pending = holdSearches();
    await typeAndSend('ro');
    await typeAndSend('row');
    pending.get('row')!([{ id: 33, name: 'Row' }]);
    await vi.waitFor(() => expect(screen.getByText('Avoid')).toBeTruthy());
    pending.get('ro')!([{ id: 55, name: 'Rope Pushdown' }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.queryByText('Rope Pushdown')).toBeNull();
    expect(screen.getByText('Row')).toBeTruthy();
  });

  it('stays empty when a result is picked while another search is on its way', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(InjuryCard);
    await screen.findByText('Bench Press');
    const pending = holdSearches();
    await typeAndSend('row');
    pending.get('row')!([{ id: 33, name: 'Row' }]);
    const avoid = await screen.findByText('Avoid');
    await typeAndSend('curl');
    await fireEvent.click(avoid);
    pending.get('curl')!([{ id: 44, name: 'Curl' }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.queryByText('Avoid')).toBeNull();
    expect((box() as HTMLInputElement).value).toBe('');
  });

  it('does not send a search that was still waiting on its timer when a result was picked', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(InjuryCard);
    await screen.findByText('Bench Press');
    const pending = holdSearches();
    await typeAndSend('row');
    pending.get('row')!([{ id: 33, name: 'Row' }]);
    const avoid = await screen.findByText('Avoid');
    await fireEvent.input(box(), { target: { value: 'cur' } });
    await fireEvent.click(avoid);
    await vi.advanceTimersByTimeAsync(500);
    expect(pending.has('cur')).toBe(false);
    expect(screen.queryByText('Avoid')).toBeNull();
  });

  it('shows no results when the box is emptied while a search is on its way', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(InjuryCard);
    await screen.findByText('Bench Press');
    const pending = holdSearches();
    await typeAndSend('row');
    await typeAndSend('');
    pending.get('row')!([{ id: 33, name: 'Row' }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.queryByText('Avoid')).toBeNull();
  });
});
