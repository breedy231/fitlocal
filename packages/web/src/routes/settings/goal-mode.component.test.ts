// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/svelte';
import type { UserGoals } from 'fitlocal-shared';
import { invalidateCache } from '$lib/api-cache.svelte';
import { showToast } from '$lib/toast';
import SettingsPage from './+page.svelte';

// The API layer is mocked: no network. The real `cachedGet` runs on top of it.
const apiMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/api', () => ({ api: apiMock }));
vi.mock('$lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('$app/environment', () => ({ browser: true }));

// Made-up numbers, not real data.
const goalsWith = (over: Partial<UserGoals>): UserGoals => ({
  maintenanceCalories: null, targetCalories: null, targetProteinG: null, targetWeightKg: null,
  cutStartDate: null, cutEndDate: null, goalMode: null, goalModeStartDate: null, ...over,
});

// Paths the page requested that this mock doesn't know; each test checks the list is empty.
let unexpectedPaths: string[] = [];

/** Mounts the Settings page with `saved` goals; PUT /goals resolves unless `putFails` is set. */
function renderSettings(saved: UserGoals, putFails?: Error) {
  apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
    if (path === '/goals' && options?.method === 'PUT') {
      if (putFails) throw putFails;
      return {};
    }
    if (path === '/goals') return saved;
    if (path === '/goals/training-mode') return { mode: 'normal', goal: null, pending: null };
    if (path === '/injury') return null;
    if (path === '/equipment-profiles' || path === '/injury/preview') return []; // InjuryCard and the profile list load these on mount
    unexpectedPaths.push(path);
    return [];
  });
  invalidateCache('/');
  return render(SettingsPage);
}

const goalButton = (name: string) => within(screen.getByRole('group', { name: 'Goal mode' })).getByRole('button', { name });

/** The body of the PUT /goals the page sent, parsed. */
function putGoalsBody(): unknown {
  const call = apiMock.mock.calls.find(([p, o]) => p === '/goals' && o?.method === 'PUT');
  return call ? JSON.parse(call[1].body as string) : undefined;
}

const saveButton = () => screen.getByRole('button', { name: 'Save goal mode' }) as HTMLButtonElement;

/** The Save button stays disabled until the saved goals have loaded; loading also resets the choice, so wait first. */
const goalsLoaded = () => vi.waitFor(() => expect(saveButton().disabled).toBe(false));

const saveGoalMode = () => fireEvent.click(saveButton());

beforeEach(() => {
  unexpectedPaths = [];
  apiMock.mockReset();
  vi.mocked(showToast).mockClear();
});
afterEach(() => {
  expect(unexpectedPaths).toEqual([]);
});

describe('Settings goal mode control', () => {
  it('shows the saved goal as the pressed button', async () => {
    renderSettings(goalsWith({ goalMode: 'cut' }));
    await vi.waitFor(() => expect(goalButton('Cut').getAttribute('aria-pressed')).toBe('true'));
    expect(goalButton('Off').getAttribute('aria-pressed')).toBe('false');
    expect(goalButton('Lean-out').getAttribute('aria-pressed')).toBe('false');
  });

  it('Cut: sends goalMode cut with the start date, then the "Cut mode saved" toast', async () => {
    renderSettings(goalsWith({}));
    await goalsLoaded();
    await fireEvent.click(goalButton('Cut'));
    await fireEvent.input(screen.getByLabelText('Start date (blank = now)'), { target: { value: '2026-12-15' } });
    await saveGoalMode();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut mode saved', 'success'));
    expect(putGoalsBody()).toEqual({ goalMode: 'cut', goalModeStartDate: '2026-12-15' });
  });

  it('Cut with no start date sends null for it', async () => {
    renderSettings(goalsWith({}));
    await goalsLoaded();
    await fireEvent.click(goalButton('Cut'));
    await saveGoalMode();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut mode saved', 'success'));
    expect(putGoalsBody()).toEqual({ goalMode: 'cut', goalModeStartDate: null });
  });

  it('Lean-out: sends goalMode leanout, then the "Lean-out mode saved" toast', async () => {
    renderSettings(goalsWith({}));
    await goalsLoaded();
    await fireEvent.click(goalButton('Lean-out'));
    await saveGoalMode();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Lean-out mode saved', 'success'));
    expect(putGoalsBody()).toEqual({ goalMode: 'leanout', goalModeStartDate: null });
  });

  it('Off: clears the mode and the start date, then the "Goal mode off" toast', async () => {
    renderSettings(goalsWith({ goalMode: 'cut', goalModeStartDate: '2026-12-01' }));
    await goalsLoaded();
    await vi.waitFor(() => expect(goalButton('Cut').getAttribute('aria-pressed')).toBe('true'));
    await fireEvent.click(goalButton('Off'));
    await saveGoalMode();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Goal mode off', 'success'));
    expect(putGoalsBody()).toEqual({ goalMode: null, goalModeStartDate: null });
  });

  it('a failed save shows the error and no success toast', async () => {
    renderSettings(goalsWith({}), new Error('Server said no'));
    await goalsLoaded();
    await fireEvent.click(goalButton('Cut'));
    await saveGoalMode();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Server said no', 'error'));
    expect(showToast).not.toHaveBeenCalledWith('Cut mode saved', 'success');
  });
});
