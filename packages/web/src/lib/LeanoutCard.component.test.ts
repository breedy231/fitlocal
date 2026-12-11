// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { tick } from 'svelte';
import { render, screen } from '@testing-library/svelte';
import type { LeanoutStatus, UserGoals } from 'fitlocal-shared';
import { invalidateCache } from '$lib/api-cache.svelte';
import LeanoutCard from './LeanoutCard.svelte';

// The data layer is mocked: no network. `cachedGet` (the real one) calls `api`.
const apiMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/api', () => ({ api: apiMock }));
vi.mock('$lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('$app/environment', () => ({ browser: true }));

// Made-up numbers, not real data.
const baseStatus: LeanoutStatus = {
  today: '2026-12-10',
  mode: { mode: 'leanout', goal: 'leanout', pending: null },
  goal: 'leanout',
  weight: {
    latestKg: 90, latestDate: '2026-12-10', weeklyRatePct: -0.7, weeklyRateLb: -1.4, pace: 'on_track',
  },
  intake: {
    windowDays: 28, loggedDays: 12, avgLoggedCalories: 2300, weightChangeLb: null,
    estimatedMaintenance: null, suggestedTargetCalories: null, reason: 'not_enough_logged_days',
  },
  runsThisWeek: null,
  waistCm: { latest: null, latestDate: null, change: null, sinceDate: null },
  bodyFatPct: { latest: null, latestDate: null, change: null, sinceDate: null },
  lifts: [],
  onTrack: true,
};

const cutStatus: LeanoutStatus = {
  ...baseStatus,
  mode: { mode: 'leanout', goal: 'cut', pending: null },
  goal: 'cut',
  runsThisWeek: 2,
};

const goals: UserGoals = {
  maintenanceCalories: null, targetCalories: 2100, targetProteinG: null, targetWeightKg: null,
  cutStartDate: null, cutEndDate: null, goalMode: null, goalModeStartDate: null,
};

// cachedGet keeps a module-level cache; clear it so each test fetches its own status.
// (Don't vi.resetModules() here: a second copy of Svelte's runtime breaks mounting.)
function renderCard(status: LeanoutStatus) {
  apiMock.mockImplementation(async (path: string) => {
    if (path === '/leanout-status') return status;
    if (path === '/goals') return goals;
    throw new Error(`unexpected request: ${path}`);
  });
  invalidateCache('/');
  return render(LeanoutCard);
}

beforeEach(() => {
  apiMock.mockReset();
});

describe('LeanoutCard', () => {
  it('cut: heading, weekly rate in lb, runs this week, meal-logging line', async () => {
    renderCard(cutStatus);
    expect(await screen.findByRole('heading', { name: 'Cut' })).toBeTruthy();
    expect(screen.getByText(/-1\.4 lb\/wk/)).toBeTruthy();
    expect(screen.getByText('Runs this week: 2 of 3')).toBeTruthy();
    expect(screen.getByText(/Log every meal for 3 weeks/)).toBeTruthy();
    expect(screen.getByText(/12 of 21 days logged/)).toBeTruthy();
    expect(screen.getByText(/goal 1-1\.5 lb\/wk/)).toBeTruthy();
  });

  it('cut: prefers the API lb rate over one derived from the % rate', async () => {
    // 90 kg at -0.7%/week would derive to -1.4 lb; the API says -1.2.
    renderCard({ ...cutStatus, weight: { ...cutStatus.weight, weeklyRateLb: -1.2 } });
    expect(await screen.findByText(/-1\.2 lb\/wk/)).toBeTruthy();
    expect(screen.queryByText(/-1\.4 lb/)).toBeNull();
  });

  it('cut: shows the real maintenance once the intake estimate is trusted', async () => {
    renderCard({
      ...cutStatus,
      intake: {
        windowDays: 28, loggedDays: 26, avgLoggedCalories: 2400, weightChangeLb: -0.5,
        estimatedMaintenance: 2500, suggestedTargetCalories: 1900, reason: null,
      },
    });
    expect(await screen.findByText(/Real maintenance ≈ 2,500 kcal/)).toBeTruthy();
    expect(screen.getByText('Current target: 2,100 kcal')).toBeTruthy();
    expect(screen.queryByText(/Log every meal/)).toBeNull();
  });

  it('lean-out: Lean-out heading and none of the cut-only lines', async () => {
    renderCard(baseStatus);
    expect(await screen.findByRole('heading', { name: 'Lean-out' })).toBeTruthy();
    expect(screen.getByText(/goal −0\.5 to −1%\/wk/)).toBeTruthy();
    expect(screen.queryByText(/Runs this week/)).toBeNull();
    expect(screen.queryByText(/Log every meal/)).toBeNull();
    expect(screen.queryByText(/lb\/wk/)).toBeNull();
  });

  it('shows nothing while no goal mode is on', async () => {
    renderCard({ ...baseStatus, mode: { mode: 'normal', goal: null, pending: null }, goal: null });
    // Let the mocked responses land and the card update before checking it stayed hidden.
    await Promise.all(apiMock.mock.results.map(r => r.value));
    await tick();
    expect(apiMock).toHaveBeenCalledWith('/leanout-status');
    expect(screen.queryByRole('heading')).toBeNull();
  });
});
