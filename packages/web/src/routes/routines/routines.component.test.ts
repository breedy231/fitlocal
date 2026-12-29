// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import { showToast } from '$lib/toast';
import RoutinesPage from './+page.svelte';

// Real `$lib/api`; only the network (global fetch), toasts and confirm() are stubbed.
vi.mock('$lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('$app/env', () => ({ browser: true }));

const fetchMock = vi.fn();
const confirmMock = vi.fn();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const routine = {
  id: 7,
  name: 'Trainer Upper Day',
  exercises: [{ exerciseId: 1, exerciseName: 'Bench Press', targetSets: 3, targetReps: 10 }],
};

/** GET /routines returns the one routine; DELETE /routines/7 succeeds. */
function stubFetch() {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return json({ ok: true });
    return json([routine]);
  });
}

const deleteCalls = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE');

async function deleteButton(container: HTMLElement) {
  await waitFor(() => expect(container.textContent).toContain('Trainer Upper Day'));
  return container.querySelector('button[aria-label="Delete Trainer Upper Day"]') as HTMLButtonElement;
}

beforeEach(() => {
  fetchMock.mockReset();
  confirmMock.mockReset();
  vi.mocked(showToast).mockClear();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('confirm', confirmMock);
  localStorage.setItem('fitlocal_api_key', 'test-key');
  stubFetch();
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Routines page delete', () => {
  it('has a delete button labelled with the routine name and a 44px tap target', async () => {
    const { container } = render(RoutinesPage);
    const btn = await deleteButton(container);
    expect(btn).not.toBeNull();
    expect(btn.classList.contains('w-11')).toBe(true);
    expect(btn.classList.contains('h-11')).toBe(true);
  });

  it('does nothing when the confirm is declined', async () => {
    confirmMock.mockReturnValue(false);
    const { container } = render(RoutinesPage);
    await fireEvent.click(await deleteButton(container));

    expect(confirmMock).toHaveBeenCalledWith('Delete "Trainer Upper Day"? This cannot be undone.');
    // api() awaits IndexedDB before fetch, so give an unguarded DELETE time to arrive.
    await new Promise(r => setTimeout(r, 100));
    expect(deleteCalls()).toHaveLength(0);
    expect(container.textContent).toContain('Trainer Upper Day');
    expect(showToast).not.toHaveBeenCalledWith('Routine deleted', 'success');
  });

  it('deletes once and removes the routine when the confirm is accepted', async () => {
    confirmMock.mockReturnValue(true);
    const { container } = render(RoutinesPage);
    await fireEvent.click(await deleteButton(container));

    expect(confirmMock).toHaveBeenCalledWith('Delete "Trainer Upper Day"? This cannot be undone.');
    await waitFor(() => expect(container.textContent).not.toContain('Trainer Upper Day'));
    const calls = deleteCalls();
    expect(calls).toHaveLength(1);
    expect(String(calls[0][0])).toMatch(/\/routines\/7$/);
    expect(showToast).toHaveBeenCalledWith('Routine deleted', 'success');
  });
});
