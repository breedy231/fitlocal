// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, within } from '@testing-library/svelte';
import ExclusionsCard from './ExclusionsCard.svelte';

// Only `api` is replaced; ApiError stays the real class.
const apiMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/api', async (orig) => ({ ...(await orig<typeof import('$lib/api')>()), api: apiMock }));
vi.mock('$lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('$app/env', () => ({ browser: true }));

import { ApiError } from '$lib/api';

const KEY = 'fitlocal-report-exclusions';
const NAMES: Record<number, string> = { 11: 'Bench Press', 22: 'Squat', 33: 'Row' };
const stored = () => localStorage.getItem(KEY);

/** Per-id lookup outcome: a name, 'fail' (dropped connection) or 404. */
let lookup: Record<number, 'ok' | 'fail' | 404> = {};
let searchReply: (q: string) => Promise<{ id: number; name: string }[]> | { id: number; name: string }[] = () => [];

beforeEach(() => {
  apiMock.mockReset();
  localStorage.clear();
  lookup = {};
  searchReply = () => [{ id: 33, name: NAMES[33] }];
  apiMock.mockImplementation(async (path: string) => {
    const m = path.match(/^\/exercises\/(\d+)$/);
    if (m) {
      const id = Number(m[1]);
      const how = lookup[id] ?? 'ok';
      if (how === 'fail') throw new TypeError('Load failed');
      if (how === 404) throw new ApiError('Not found', 404, { error: 'Not found' });
      return { id, name: NAMES[id] };
    }
    if (path.startsWith('/exercises/search')) return searchReply(decodeURIComponent(path.split('q=')[1]));
    throw new Error(`unexpected request: ${path}`);
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

async function search(q: string) {
  const input = screen.getByPlaceholderText('Search exercises...') as HTMLInputElement;
  await fireEvent.input(input, { target: { value: q } });
  await vi.advanceTimersByTimeAsync(300);
}
const removeButtonFor = (name: string) =>
  within(screen.getByText(name).parentElement as HTMLElement).getByText('Remove');

describe('ExclusionsCard: every lookup works (same as before)', () => {
  it('shows the stored exercises by name and writes nothing while loading', async () => {
    localStorage.setItem(KEY, '[11,22]');
    render(ExclusionsCard);
    expect(await screen.findByText('Bench Press')).toBeTruthy();
    expect(await screen.findByText('Squat')).toBeTruthy();
    expect(stored()).toBe('[11,22]');
  });

  it('says so when nothing is excluded', () => {
    render(ExclusionsCard);
    expect(screen.getByText('No exercises excluded')).toBeTruthy();
    expect(stored()).toBeNull();
  });

  it('adds an exercise from search and stores its id', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(KEY, '[11]');
    render(ExclusionsCard);
    await screen.findByText('Bench Press');
    await search('row');
    await fireEvent.click(await screen.findByText('+ exclude'));
    expect(stored()).toBe('[11,33]');
    expect(screen.getByText('Row')).toBeTruthy();
  });

  it('removes an exercise and stores the rest', async () => {
    localStorage.setItem(KEY, '[11,22]');
    render(ExclusionsCard);
    await screen.findByText('Squat');
    await fireEvent.click(removeButtonFor('Squat'));
    expect(stored()).toBe('[11]');
    expect(screen.queryByText('Squat')).toBeNull();
  });
});

describe('ExclusionsCard: a lookup that cannot be answered', () => {
  it('keeps the id when the lookup fails and the user excludes another exercise', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(KEY, '[11,22]');
    lookup[22] = 'fail';
    render(ExclusionsCard);
    await screen.findByText('Bench Press');
    await search('row');
    await fireEvent.click(await screen.findByText('+ exclude'));
    expect(stored()).toBe('[11,22,33]');
  });

  it('shows "Exercise #22" for a failed lookup, and that row can be removed', async () => {
    localStorage.setItem(KEY, '[11,22]');
    lookup[22] = 'fail';
    render(ExclusionsCard);
    await fireEvent.click(await screen.findByText(/Exercise #22/).then(el => within(el.parentElement as HTMLElement).getByText('Remove')));
    expect(stored()).toBe('[11]');
    expect(screen.queryByText('Exercise #22')).toBeNull();
  });

  it('adding before the names have loaded keeps every stored id', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(KEY, '[11,22]');
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/exercises/search')) return [{ id: 33, name: NAMES[33] }];
      await gate;
      const id = Number(path.split('/')[2]);
      return { id, name: NAMES[id] };
    });
    render(ExclusionsCard);
    await search('row');
    await fireEvent.click(await screen.findByText('+ exclude'));
    expect(stored()).toBe('[11,22,33]');
    expect(screen.getByText('Row')).toBeTruthy(); // the added row is on screen before the others
    release();
    expect(await screen.findByText('Bench Press')).toBeTruthy();
    expect(stored()).toBe('[11,22,33]');
  });

  it('removing a row added before the names loaded keeps every stored id', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(KEY, '[11,22]');
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/exercises/search')) return [{ id: 33, name: NAMES[33] }];
      await gate;
      const id = Number(path.split('/')[2]);
      return { id, name: NAMES[id] };
    });
    render(ExclusionsCard);
    await search('row');
    await fireEvent.click(await screen.findByText('+ exclude'));
    await fireEvent.click(removeButtonFor('Row'));
    expect(stored()).toBe('[11,22]');
    release();
    expect(await screen.findByText('Bench Press')).toBeTruthy();
    expect(await screen.findByText('Squat')).toBeTruthy();
  });

  it('leaves out an id whose exercise was deleted (404), and the next save drops it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(KEY, '[11,22]');
    lookup[22] = 404;
    render(ExclusionsCard);
    await screen.findByText('Bench Press');
    expect(screen.queryByText(/Exercise #22/)).toBeNull();
    expect(stored()).toBe('[11,22]'); // loading alone writes nothing
    await search('row');
    await fireEvent.click(await screen.findByText('+ exclude'));
    expect(stored()).toBe('[11,33]');
  });

  it.each([['{"a":1}'], ['"11"'], ['[1.5]'], ['["11"]'], ['[null]'], ['not json'], ['[-1]'], ['[0]']])(
    'treats stored %s as an empty list',
    async (raw) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      localStorage.setItem(KEY, raw);
      render(ExclusionsCard);
      expect(screen.getByText('No exercises excluded')).toBeTruthy();
      expect(apiMock.mock.calls.filter(([p]) => !p.startsWith('/exercises/search'))).toHaveLength(0);
      await search('row');
      await fireEvent.click(await screen.findByText('+ exclude'));
      expect(stored()).toBe('[33]');
    },
  );
});

describe('ExclusionsCard: search', () => {
  it('a search still waiting on its timer when a result is added never runs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(ExclusionsCard);
    await search('row');
    const button = await screen.findByText('+ exclude');
    await fireEvent.input(screen.getByPlaceholderText('Search exercises...'), { target: { value: 'bench' } });
    await fireEvent.click(button);
    await vi.advanceTimersByTimeAsync(400);
    expect(apiMock.mock.calls.filter(([p]) => p.includes('bench'))).toHaveLength(0);
    expect(screen.queryByText('+ exclude')).toBeNull();
  });

  it('an answer still on its way when a result is added is ignored', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let releaseSlow!: () => void;
    const slow = new Promise<void>(r => { releaseSlow = r; });
    searchReply = async (q) => {
      if (q === 'slow') { await slow; return [{ id: 11, name: 'Bench Press' }]; }
      return [{ id: 33, name: 'Row' }];
    };
    render(ExclusionsCard);
    await search('row');
    const button = await screen.findByText('+ exclude');
    await search('slow'); // sent, not answered yet
    await fireEvent.click(button);
    releaseSlow();
    await vi.advanceTimersByTimeAsync(10);
    expect(screen.queryByText('+ exclude')).toBeNull();
    expect(screen.queryAllByText('Bench Press')).toHaveLength(0);
  });

  it('ignores an old search answer that arrives last', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let releaseOld!: () => void;
    const old = new Promise<void>(r => { releaseOld = r; });
    searchReply = async (q) => {
      if (q === 'be') { await old; return [{ id: 11, name: 'Bench Press' }]; }
      return [{ id: 33, name: 'Row' }];
    };
    render(ExclusionsCard);
    await search('be');
    await search('row');
    expect(await screen.findByText('+ exclude')).toBeTruthy();
    expect(screen.getByText('Row')).toBeTruthy();
    releaseOld();
    await vi.advanceTimersByTimeAsync(10);
    expect(screen.getByText('Row')).toBeTruthy();
    expect(screen.queryByText('Bench Press')).toBeNull();
  });
});

describe('ExclusionsCard: tap targets', () => {
  it('Remove is at least 44px tall with side padding', async () => {
    localStorage.setItem(KEY, '[11]');
    render(ExclusionsCard);
    await screen.findByText('Bench Press');
    const remove = removeButtonFor('Bench Press');
    expect(remove.classList.contains('min-h-[44px]')).toBe(true);
    expect(remove.classList.contains('px-3')).toBe(true);
  });

  it('search result rows are at least 44px tall', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(ExclusionsCard);
    await search('row');
    const rowButton = (await screen.findByText('+ exclude')).closest('button') as HTMLElement;
    expect(rowButton.classList.contains('min-h-[44px]')).toBe(true);
  });
});
