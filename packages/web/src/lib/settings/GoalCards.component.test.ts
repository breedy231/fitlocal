// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, within } from '@testing-library/svelte';
import type { UserGoals } from 'fitlocal-shared';
import { invalidateCache } from '$lib/api-cache.svelte';
import { showToast } from '$lib/toast';
import Target from './GoalCards.svelte';

// The API layer is mocked: no network. The real `cachedGet` runs on top of it.
const apiMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/api', () => ({ api: apiMock }));
vi.mock('$lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('$app/env', () => ({ browser: true }));

// Made-up numbers, not real data.
const goalsWith = (over: Partial<UserGoals>): UserGoals => ({
  maintenanceCalories: null, targetCalories: null, targetProteinG: null, targetWeightKg: null,
  cutStartDate: null, cutEndDate: null, goalMode: null, goalModeStartDate: null, ...over,
});
const stored = goalsWith({
  maintenanceCalories: 2400, targetCalories: 1900, targetProteinG: 170, targetWeightKg: 70.5,
  cutStartDate: '2026-12-01', cutEndDate: '2027-02-23',
});

let unexpectedPaths: string[] = [];
/** What GET /goals answers next; a function so a test can change it between requests. */
let goalsReply: () => UserGoals | Promise<UserGoals> = () => stored;

function mockApi(putFails?: Error) {
  apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
    if (path === '/goals' && options?.method === 'PUT') {
      if (putFails) throw putFails;
      return {};
    }
    if (path === '/goals') return goalsReply();
    if (path === '/goals/training-mode') return { mode: 'normal', goal: null, pending: null };
    if (path === '/injury') return null;
    if (path === '/equipment-profiles' || path === '/injury/preview') return [];
    unexpectedPaths.push(path);
    return [];
  });
}

function renderCards() {
  mockApi();
  invalidateCache('/');
  return render(Target);
}

const cutCard = () => screen.getByRole('heading', { name: 'Cut Phase' }).parentElement as HTMLElement;
const field = (placeholder: string) => within(cutCard()).getByPlaceholderText(placeholder) as HTMLInputElement;
const maintenance = () => field('2200');
const dailyTarget = () => field('1800');
const protein = () => field('180');
const goalWeight = () => field('175');
const dateInputs = () => cutCard().querySelectorAll('input[type="date"]') as NodeListOf<HTMLInputElement>;
const saveButton = () => within(cutCard()).getByRole('button', { name: /Save Cut Goals|Saving/ }) as HTMLButtonElement;
const type = (el: HTMLElement, value: string) => fireEvent.input(el, { target: { value } });

/** The PUT /goals bodies sent so far, parsed. */
const putBodies = () =>
  apiMock.mock.calls.filter(([p, o]) => p === '/goals' && o?.method === 'PUT').map(([, o]) => JSON.parse(o.body as string));

const formLoaded = () => vi.waitFor(() => expect(protein().value).toBe('170'));

beforeEach(() => {
  unexpectedPaths = [];
  goalsReply = () => stored;
  apiMock.mockReset();
  vi.mocked(showToast).mockClear();
  vi.stubGlobal('confirm', vi.fn(() => true));
});
afterEach(() => {
  expect(unexpectedPaths).toEqual([]);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Cut Phase card (behaviour that must not change)', () => {
  it('shows the stored goals, the weight in whole pounds', async () => {
    renderCards();
    await formLoaded();
    expect(maintenance().value).toBe('2400');
    expect(dailyTarget().value).toBe('1900');
    expect(goalWeight().value).toBe('155');
    expect([...dateInputs()].map((d) => d.value)).toEqual(['2026-12-01', '2027-02-23']);
  });

  it('End cut asks, then sends exactly its four nulls', async () => {
    renderCards();
    await formLoaded();
    goalsReply = () => goalsWith({ maintenanceCalories: 2400, targetProteinG: 170 }); // what the server holds afterwards
    await fireEvent.click(within(cutCard()).getByRole('button', { name: 'End cut' }));
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut ended', 'success'));
    expect(confirm).toHaveBeenCalledOnce();
    expect(putBodies()).toEqual([{ targetCalories: null, targetWeightKg: null, cutStartDate: null, cutEndDate: null }]);
    expect(dailyTarget().value).toBe('');
    expect(goalWeight().value).toBe('');
  });

  it('End cut sends nothing when the question is declined', async () => {
    renderCards();
    await formLoaded();
    vi.stubGlobal('confirm', vi.fn(() => false));
    await fireEvent.click(within(cutCard()).getByRole('button', { name: 'End cut' }));
    expect(putBodies()).toEqual([]);
  });

  it('a negative number shows the error and sends nothing', async () => {
    renderCards();
    await formLoaded();
    await type(dailyTarget(), '-5');
    await fireEvent.click(saveButton());
    expect(showToast).toHaveBeenCalledWith('Daily Target must be 1 or more.', 'error');
    expect(putBodies()).toEqual([]);
  });

  it('focusing an empty date fills the default dates', async () => {
    goalsReply = () => goalsWith({});
    renderCards();
    await vi.waitFor(() => expect(saveButton().disabled).toBe(false));
    await fireEvent.focus(dateInputs()[0]);
    expect(dateInputs()[0].value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(dateInputs()[1].value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('Cut Phase card saves only what changed', () => {
  it('when the goals request fails the button is disabled and nothing is sent', async () => {
    goalsReply = () => Promise.reject(new Error('down'));
    renderCards();
    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledWith('/goals'));
    await new Promise((r) => setTimeout(r, 20));
    expect(saveButton().disabled).toBe(true);
    await fireEvent.click(saveButton());
    expect(putBodies()).toEqual([]);
  });

  it('70.5 kg stored, only protein changed: the body is just protein', async () => {
    renderCards();
    await formLoaded();
    await type(protein(), '180');
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut goals saved!', 'success'));
    expect(putBodies()).toEqual([{ targetProteinG: 180 }]);
  });

  it('a malformed stored date is not sent when only calories change', async () => {
    goalsReply = () => ({ ...stored, cutStartDate: '2099-1-5' });
    renderCards();
    await formLoaded();
    await type(dailyTarget(), '1800');
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut goals saved!', 'success'));
    expect(putBodies()).toEqual([{ targetCalories: 1800 }]);
  });

  it('clearing a malformed stored date sends null for it', async () => {
    goalsReply = () => ({ ...stored, cutStartDate: '2099-1-5' });
    renderCards();
    await formLoaded();
    await type(dateInputs()[0], '');
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut goals saved!', 'success'));
    expect(putBodies()).toEqual([{ cutStartDate: null }]);
  });

  it('an old copy first, then a fresh one with another protein target: only calories are sent', async () => {
    // Prime the cache with an old copy, then let the page start from it and fetch a fresher one.
    renderCards();
    await formLoaded();
    cleanup();
    // Two minutes later the cached copy is older than its 1-minute freshness, so mounting shows it and fetches again.
    const realNow = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 120_000);
    let release!: (g: UserGoals) => void;
    goalsReply = () => new Promise<UserGoals>((r) => (release = r));
    render(Target);
    await vi.waitFor(() => expect(protein().value).toBe('170')); // old copy from the cache
    await type(dailyTarget(), '1800');
    release({ ...stored, targetProteinG: 190 });
    await vi.waitFor(() => expect(protein().value).toBe('190')); // untouched field refilled
    expect(dailyTarget().value).toBe('1800'); // touched field kept
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut goals saved!', 'success'));
    expect(putBodies()).toEqual([{ targetCalories: 1800 }]);
  });

  it('after End cut, the old target typed again is sent', async () => {
    renderCards();
    await formLoaded();
    goalsReply = () => goalsWith({ maintenanceCalories: 2400, targetProteinG: 170 }); // what the server holds now
    await fireEvent.click(within(cutCard()).getByRole('button', { name: 'End cut' }));
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut ended', 'success'));
    await type(dailyTarget(), '1900');
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut goals saved!', 'success'));
    expect(putBodies()).toEqual([
      { targetCalories: null, targetWeightKg: null, cutStartDate: null, cutEndDate: null },
      { targetCalories: 1900 },
    ]);
  });

  it('an emptied field sends null', async () => {
    renderCards();
    await formLoaded();
    await type(maintenance(), '');
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut goals saved!', 'success'));
    expect(putBodies()).toEqual([{ maintenanceCalories: null }]);
  });

  it('no change sends no request but still shows the saved toast', async () => {
    renderCards();
    await formLoaded();
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut goals saved!', 'success'));
    expect(putBodies()).toEqual([]);
  });

  it('a second save right after a save sends nothing, even for a goal weight that is not whole pounds', async () => {
    renderCards();
    await formLoaded();
    await type(goalWeight(), '160.4');
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(putBodies()).toHaveLength(1));
    expect(putBodies()[0]).toEqual({ targetWeightKg: expect.closeTo(160.4 / 2.20462, 10) });
    await vi.waitFor(() => expect(saveButton().disabled).toBe(false));
    await fireEvent.click(saveButton());
    expect(putBodies()).toHaveLength(1);
  });

  it('typing before the goals load is kept, and only that field is sent', async () => {
    let release!: (g: UserGoals) => void;
    goalsReply = () => new Promise<UserGoals>((r) => (release = r));
    renderCards();
    expect(saveButton().disabled).toBe(true);
    await type(dailyTarget(), '1700');
    release(stored);
    await vi.waitFor(() => expect(protein().value).toBe('170'));
    expect(dailyTarget().value).toBe('1700');
    await fireEvent.click(saveButton());
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Cut goals saved!', 'success'));
    expect(putBodies()).toEqual([{ targetCalories: 1700 }]);
  });
});
