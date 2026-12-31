// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { invalidateCache } from '$lib/api-cache.svelte';
import { showToast } from '$lib/toast';
import ProgramsPage from './+page.svelte';

// Real `$lib/api` and `cachedGet`; only the network (global fetch) and toasts are stubbed.
vi.mock('$lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('$app/env', () => ({ browser: true }));

const fetchMock = vi.fn();
const realCreateObjectURL = URL.createObjectURL;
const realRevokeObjectURL = URL.revokeObjectURL;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// Two made-up programs; the second is the active one.
const programs = [
  { id: 1, name: 'Test Plan A', source: null, dayCount: 3, daysPerWeek: 3, durationWeeks: 8 },
  { id: 2, name: 'Test Plan B', source: null, dayCount: 4, daysPerWeek: 4, durationWeeks: null },
];

function stubFetch() {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === 'DELETE' && u.endsWith('/programs/1')) return json({ ok: true });
    if (u.endsWith('/programs/1/export')) return json({ name: 'Test Plan A', days: [] });
    if (u.endsWith('/programs/active')) return json(null);
    if (u.endsWith('/programs')) return json(programs);
    return json([]);
  });
}

const calls = (method: string, suffix: string) =>
  fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? 'GET') === method && String(url).endsWith(suffix));

beforeEach(() => {
  fetchMock.mockReset();
  vi.mocked(showToast).mockClear();
  vi.stubGlobal('fetch', fetchMock);
  // jsdom has no object URLs; the export handler needs them.
  URL.createObjectURL = vi.fn(() => 'blob:test');
  URL.revokeObjectURL = vi.fn();
  localStorage.setItem('fitlocal_api_key', 'test-key');
  invalidateCache('/');
  stubFetch();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  URL.createObjectURL = realCreateObjectURL;
  URL.revokeObjectURL = realRevokeObjectURL;
  localStorage.clear();
});

describe('Programs list tap targets', () => {
  it('Activate is 44px tall; export and delete are 44px square and named after their program', async () => {
    render(ProgramsPage);
    const activate = (await screen.findAllByRole('button', { name: 'Activate' }))[0];
    expect(activate.classList.contains('min-h-[44px]')).toBe(true);

    for (const name of ['Test Plan A', 'Test Plan B']) {
      for (const verb of ['Export', 'Delete']) {
        const btn = screen.getByRole('button', { name: `${verb} ${name}` });
        expect(btn.classList.contains('w-11')).toBe(true);
        expect(btn.classList.contains('h-11')).toBe(true);
      }
    }
  });

  it('the actions sit in a row below the title link, not over it', async () => {
    render(ProgramsPage);
    const exportBtn = await screen.findByRole('button', { name: 'Export Test Plan A' });
    const actions = exportBtn.parentElement as HTMLElement;
    expect(actions.classList.contains('absolute')).toBe(false);
    expect(actions.classList.contains('justify-end')).toBe(true);
    const link = screen.getByText('Test Plan A').closest('a') as HTMLElement;
    expect(link.contains(exportBtn)).toBe(false);
    expect(link.nextElementSibling).toBe(actions);
    // The title no longer reserves room for the old corner buttons.
    expect(link.querySelector('.pr-16')).toBeNull();
  });

  it('Export still downloads the program', async () => {
    render(ProgramsPage);
    await fireEvent.click(await screen.findByRole('button', { name: 'Export Test Plan A' }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Program exported', 'success'));
    expect(calls('GET', '/programs/1/export')).toHaveLength(1);
  });

  it('Delete still asks first, then deletes', async () => {
    const confirmMock = vi.fn(() => true);
    vi.stubGlobal('confirm', confirmMock);
    render(ProgramsPage);
    await fireEvent.click(await screen.findByRole('button', { name: 'Delete Test Plan A' }));
    expect(confirmMock).toHaveBeenCalledWith('Delete "Test Plan A"? This cannot be undone.');
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Program deleted', 'info'));
    expect(calls('DELETE', '/programs/1')).toHaveLength(1);
  });
});
