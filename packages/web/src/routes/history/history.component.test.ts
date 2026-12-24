// @vitest-environment jsdom
// Pins what the History page does today (rows, expand, single and bulk delete,
// edit-mode selection, search, calendar tap) so later changes to it show up as
// test failures. All data is made up. Deliberately NOT pinned: how many detail
// requests the page makes, stale searches, and the text of an empty or failed
// list, because later steps change those on purpose. The detail request counts
// are pinned in "History opening a workout" at the end of this file.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/svelte';
import { invalidateCache } from '$lib/api-cache.svelte';
import HistoryPage from './+page.svelte';

// The API layer is mocked: no network. The real `cachedGet` runs on top of it.
const apiMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/api', () => ({ api: apiMock, getWorkoutHr: vi.fn() }));
vi.mock('$app/env', () => ({ browser: true }));

// The three workouts sit on days 3, 2 and 1 of the current month, so the
// calendar (which opens on the current month) can reach them.
const now = new Date();
const YEAR = now.getFullYear();
const MONTH = now.getMonth() + 1;
const dateOf = (day: number) => `${YEAR}-${String(MONTH).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
/** The page's own date format, built the same way, so the test doesn't depend on today's date. */
const labelOf = (day: number) =>
  new Date(dateOf(day) + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

const base = { locationProfile: null, effortRating: null };
const listItems = [
  // Part finished: 3 of 4 sets done.
  { ...base, id: 1, date: dateOf(3), notes: 'push day', exerciseCount: 2, setCount: 4, completedSetCount: 3 },
  { ...base, id: 2, date: dateOf(2), notes: 'pull day', exerciseCount: 1, setCount: 3, completedSetCount: 3 },
  { ...base, id: 3, date: dateOf(1), notes: 'legs day', exerciseCount: 1, setCount: 2, completedSetCount: 2 },
];

const exRef = (id: number, name: string) => ({
  id, name, restSeconds: null, imageUrl: null, primaryMuscles: [], secondaryMuscles: [], equipment: [],
});
const aSet = (id: number, weId: number, reps: number, completed: boolean) => ({
  id, workoutExerciseId: weId, reps, weightKg: 60, isWarmup: false, rpe: null, multiplier: null,
  durationSeconds: null, distanceMeters: null, resistance: null, completed,
});
// The list the mock server answers GET /workouts with (a test may swap in a longer one).
let currentList: typeof listItems = listItems;
const detailFor = (id: number) => {
  const item = currentList.find(w => w.id === id)!;
  const exercises =
    id === 1
      ? [
          { id: 11, workoutId: 1, exerciseId: 101, displayOrder: 0, supersetGroup: null, restSeconds: 90, exercise: exRef(101, 'Test Bench Press'), sets: [aSet(1, 11, 8, true), aSet(2, 11, 7, true)] },
          { id: 12, workoutId: 1, exerciseId: 102, displayOrder: 1, supersetGroup: null, restSeconds: 90, exercise: exRef(102, 'Test Cable Fly'), sets: [aSet(3, 12, 12, true), aSet(4, 12, 11, false)] },
        ]
      : [{ id: id * 10, workoutId: id, exerciseId: 200 + id, displayOrder: 0, supersetGroup: null, restSeconds: 90, exercise: exRef(200 + id, `Test Lift ${id}`), sets: [aSet(id * 100, id * 10, 5, true)] }];
  return { ...item, exercises };
};

// What the mock server does; each test sets these before it renders.
let searchResult: typeof listItems = [];
let deleteError: Error | null = null;
let bulkError: Error | null = null;
// Paths the page requested that this mock doesn't know; each test checks the list is empty.
let unexpectedPaths: string[] = [];
// Detail requests for these ids wait until the promise stored here is resolved.
let gates = new Map<number, Promise<void>>();
// How many more detail requests for an id fail before one succeeds.
let detailFailures = new Map<number, number>();

function serve(path: string, options?: RequestInit): unknown {
  const method = (options?.method ?? 'GET').toUpperCase();
  if (method === 'DELETE') {
    if (path === '/workouts/bulk') {
      if (bulkError) throw bulkError;
      return undefined;
    }
    if (/^\/workouts\/\d+$/.test(path)) {
      if (deleteError) throw deleteError;
      return undefined;
    }
  }
  if (method === 'GET') {
    if (path === '/workouts') return currentList;
    if (path.startsWith('/workouts?exerciseName=')) return searchResult;
    const one = path.match(/^\/workouts\/(\d+)$/);
    if (one) {
      const id = Number(one[1]);
      const failsLeft = detailFailures.get(id) ?? 0;
      if (failsLeft > 0) {
        detailFailures.set(id, failsLeft - 1);
        throw new Error('Server said no');
      }
      const gate = gates.get(id);
      if (gate) return gate.then(() => detailFor(id));
      return detailFor(id);
    }
    if (path.startsWith('/reports/calendar')) {
      return { days: [1, 2, 3].map(d => ({ date: dateOf(d), workoutCount: 1, totalSets: 3, primaryMuscles: [] })) };
    }
  }
  unexpectedPaths.push(`${method} ${path}`);
  throw new Error(`unexpected request ${method} ${path}`);
}

async function renderHistory() {
  apiMock.mockImplementation(async (path: string, options?: RequestInit) => serve(path, options));
  render(HistoryPage);
  await screen.findByText(labelOf(3));
}

const rowOf = (id: number) => document.getElementById(`workout-${id}`) as HTMLElement;
/** The row's tappable header (the first button in the row). */
const rowHeader = (id: number) => within(rowOf(id)).getAllByRole('button')[0];
const openRow = async (id: number) => {
  await fireEvent.click(rowHeader(id));
};
/** DELETE requests the page sent, as [path, parsed body]. */
const deleteCalls = () =>
  apiMock.mock.calls
    .filter(([, o]) => (o as RequestInit | undefined)?.method === 'DELETE')
    .map(([p, o]) => [p, (o as RequestInit).body ? JSON.parse((o as RequestInit).body as string) : undefined]);
const requested = (path: string) => apiMock.mock.calls.some(([p]) => p === path);
const searchBox = () => screen.getByPlaceholderText('Search by exercise name...') as HTMLInputElement;
const typeSearch = (value: string) => fireEvent.input(searchBox(), { target: { value } });
/** The "Delete Workout" dialog's card (the dialogs have no role). */
const singleDialog = () => screen.getByText('Delete Workout').parentElement as HTMLElement;
const bulkBar = () => screen.getByRole('button', { name: /^Delete Selected/ }) as HTMLButtonElement;

beforeEach(() => {
  searchResult = [];
  deleteError = null;
  bulkError = null;
  unexpectedPaths = [];
  currentList = listItems;
  gates = new Map();
  detailFailures = new Map();
  apiMock.mockReset();
  // Reject BEFORE invalidating: invalidateCache('/') makes pages from earlier
  // tests fetch again, and an answer there would fill the cache for this test.
  apiMock.mockRejectedValue(new Error('no mock set up'));
  invalidateCache('/');
  // Those refetches are calls too; drop them so a test counts only its own page's requests.
  apiMock.mockClear();
  // jsdom has no scrollIntoView; the calendar tap calls it.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  expect(unexpectedPaths).toEqual([]);
});

describe('History rows', () => {
  it('show the date, notes, exercise count and done/total sets of a part-finished workout', async () => {
    await renderHistory();
    const row = within(rowOf(1));
    expect(row.getByText(labelOf(3))).toBeTruthy();
    expect(row.getByText('push day')).toBeTruthy();
    expect(row.getByText('2 exercises')).toBeTruthy();
    expect(row.getByText('3/4 sets')).toBeTruthy();
    // A finished workout shows just the total.
    expect(within(rowOf(2)).getByText('3 sets')).toBeTruthy();
  });

  it('tapping a row opens it with its exercises and sets; tapping again closes it', async () => {
    await renderHistory();
    await openRow(1);
    await within(rowOf(1)).findByText('Test Bench Press');
    expect(within(rowOf(1)).getByText('Test Cable Fly')).toBeTruthy();
    expect(within(rowOf(1)).getByText(/^8 reps/)).toBeTruthy();
    expect(within(rowOf(1)).getByText(/^7 reps/)).toBeTruthy();
    expect(within(rowOf(1)).getByText(/not done/)).toBeTruthy();
    // Other rows stay closed (the Delete button only exists in an open row).
    expect(within(rowOf(2)).queryByRole('button', { name: 'Delete' })).toBeNull();

    await openRow(1);
    expect(within(rowOf(1)).queryByText('Test Bench Press')).toBeNull();
    expect(within(rowOf(1)).queryByRole('button', { name: 'Delete' })).toBeNull();
  });
});

describe('History single delete', () => {
  async function askToDelete(id: number) {
    await openRow(id);
    await fireEvent.click(await within(rowOf(id)).findByRole('button', { name: 'Delete' }));
  }

  it('asks first; Cancel sends nothing and keeps the row', async () => {
    await renderHistory();
    await askToDelete(2);
    expect(screen.getByText('Delete this workout? This cannot be undone.')).toBeTruthy();
    await fireEvent.click(within(singleDialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Delete Workout')).toBeNull();
    expect(deleteCalls()).toEqual([]);
    expect(rowOf(2)).toBeTruthy();
  });

  it('Confirm sends DELETE /workouts/:id once and removes that row only', async () => {
    await renderHistory();
    await askToDelete(2);
    await fireEvent.click(within(singleDialog()).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(rowOf(2)).toBeNull());
    expect(deleteCalls()).toEqual([['/workouts/2', undefined]]);
    expect(rowOf(1)).toBeTruthy();
    expect(rowOf(3)).toBeTruthy();
  });

  it('a failed delete keeps the row and shows "Failed to delete workout"', async () => {
    deleteError = new Error('Server said no');
    await renderHistory();
    await askToDelete(2);
    await fireEvent.click(within(singleDialog()).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/^Failed to delete workout: /)).toBeTruthy();
    expect(rowOf(2)).toBeTruthy();
    expect(deleteCalls()).toHaveLength(1);
  });
});

describe('History edit mode and bulk delete', () => {
  async function selectRows(...ids: number[]) {
    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    for (const id of ids) await fireEvent.click(rowHeader(id));
  }

  it('tapping rows selects them and the bar counts them', async () => {
    await renderHistory();
    expect(screen.queryByRole('button', { name: /^Delete Selected/ })).toBeNull();
    await selectRows(1, 3);
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected (2)');
    // Tapping a selected row again unselects it.
    await fireEvent.click(rowHeader(3));
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected (1)');
  });

  it('Confirm sends one DELETE /workouts/bulk with exactly the chosen ids and removes those rows', async () => {
    await renderHistory();
    await selectRows(1, 3);
    await fireEvent.click(bulkBar());
    expect(screen.getByText('Delete 2 workouts? This cannot be undone.')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Delete 2' }));
    await vi.waitFor(() => expect(rowOf(1)).toBeNull());
    expect(rowOf(3)).toBeNull();
    expect(rowOf(2)).toBeTruthy();
    const calls = deleteCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('/workouts/bulk');
    expect((calls[0][1] as { ids: number[] }).ids.sort()).toEqual([1, 3]);
    expect(Object.keys(calls[0][1] as object)).toEqual(['ids']);
  });

  it('a failed bulk delete keeps the rows and the selection', async () => {
    bulkError = new Error('Server said no');
    await renderHistory();
    await selectRows(1, 3);
    await fireEvent.click(bulkBar());
    await fireEvent.click(screen.getByRole('button', { name: 'Delete 2' }));
    expect(await screen.findByText(/^Failed to delete workouts: /)).toBeTruthy();
    expect(rowOf(1)).toBeTruthy();
    expect(rowOf(2)).toBeTruthy();
    expect(rowOf(3)).toBeTruthy();
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected (2)');
    expect(deleteCalls()).toHaveLength(1);
  });

  it('leaving edit mode clears the selection', async () => {
    await renderHistory();
    await selectRows(1, 2);
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected (2)');
    await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('button', { name: /^Delete Selected/ })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected');
    expect(bulkBar().disabled).toBe(true);
  });
});

describe('History search', () => {
  it('asks for /workouts?exerciseName=<encoded> after the pause; clearing shows the full list', async () => {
    searchResult = [listItems[1]];
    await renderHistory();
    const query = 'bench & press';
    const path = `/workouts?exerciseName=${encodeURIComponent(query)}`;

    await typeSearch(query);
    // Not asked straight away: the page waits for a pause in typing.
    expect(requested(path)).toBe(false);
    await vi.waitFor(() => expect(requested(path)).toBe(true));
    await vi.waitFor(() => expect(rowOf(1)).toBeNull());
    expect(rowOf(2)).toBeTruthy();
    expect(rowOf(3)).toBeNull();

    // The clear button is the only button inside the search box's wrapper.
    await fireEvent.click(searchBox().parentElement!.querySelector('button')!);
    await vi.waitFor(() => expect(rowOf(1)).toBeTruthy());
    expect(rowOf(2)).toBeTruthy();
    expect(rowOf(3)).toBeTruthy();
    expect(searchBox().value).toBe('');
  });

  it('emptying the box by typing also shows the full list', async () => {
    searchResult = [listItems[1]];
    await renderHistory();
    await typeSearch('fly');
    await vi.waitFor(() => expect(rowOf(1)).toBeNull());
    await typeSearch('');
    await vi.waitFor(() => expect(rowOf(1)).toBeTruthy());
    expect(rowOf(3)).toBeTruthy();
  });
});

describe('History calendar', () => {
  it('tapping a day opens the loaded workout of that date', async () => {
    await renderHistory();
    const day = await screen.findByRole('button', { name: '3' });
    await vi.waitFor(() => expect((day as HTMLButtonElement).disabled).toBe(false));
    await fireEvent.click(day);
    await within(rowOf(1)).findByText('Test Bench Press');
    expect(within(rowOf(1)).getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(within(rowOf(2)).queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });
});

describe('History opening a workout', () => {
  /** A list of 50 workouts, ids 1 to 50. */
  const fifty = Array.from({ length: 50 }, (_, i) => ({
    ...base, id: i + 1, date: dateOf((i % 28) + 1), notes: `note ${i + 1}`, exerciseCount: 1, setCount: 1, completedSetCount: 1,
  }));
  /** GET requests whose path starts with /workouts. */
  const workoutGets = () =>
    apiMock.mock.calls.filter(([p, o]) => (p as string).startsWith('/workouts') && !(o as RequestInit | undefined)?.method).map(([p]) => p as string);
  const detailGets = (id: number) => workoutGets().filter(p => p === `/workouts/${id}`);
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  /** Hold back the detail answer for an id; call the returned function to let it through. */
  function hold(id: number) {
    let letThrough!: () => void;
    gates.set(id, new Promise<void>(resolve => { letThrough = resolve; }));
    return letThrough;
  }

  async function renderFifty() {
    currentList = fifty;
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => serve(path, options));
    render(HistoryPage);
    await within(document.body).findByText('note 30');
    await settle();
  }

  it('makes one /workouts request on load and one more per search', async () => {
    searchResult = [fifty[4]];
    await renderFifty();
    expect(workoutGets()).toEqual(['/workouts']);

    await typeSearch('fly');
    await vi.waitFor(() => expect(rowOf(30)).toBeNull());
    await settle();
    expect(workoutGets()).toEqual(['/workouts', '/workouts?exerciseName=fly']);
  });

  it('opening a row far down the list requests its detail and shows its exercise', async () => {
    await renderFifty();
    await openRow(30);
    await within(rowOf(30)).findByText('Test Lift 30');
    expect(detailGets(30)).toHaveLength(1);
    expect(within(rowOf(30)).getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(within(rowOf(30)).getByText('Edit')).toBeTruthy();
  });

  it('closing and opening again uses the stored detail', async () => {
    await renderFifty();
    await openRow(30);
    await within(rowOf(30)).findByText('Test Lift 30');
    await openRow(30);
    expect(within(rowOf(30)).queryByText('Test Lift 30')).toBeNull();
    await openRow(30);
    expect(within(rowOf(30)).getByText('Test Lift 30')).toBeTruthy();
    expect(detailGets(30)).toHaveLength(1);
  });

  it('shows a spinner while loading, with Edit and Delete still there', async () => {
    const letThrough = hold(30);
    await renderFifty();
    await openRow(30);
    await vi.waitFor(() => expect(detailGets(30)).toHaveLength(1));
    const row = rowOf(30);
    expect(row.querySelector('.animate-spin')).not.toBeNull();
    expect(within(row).getByText('Edit')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Delete' })).toBeTruthy();
    letThrough();
    await within(row).findByText('Test Lift 30');
    expect(row.querySelector('.animate-spin')).toBeNull();
  });

  it('a failed detail says so, keeps Edit and Delete, and Try again loads it', async () => {
    detailFailures.set(30, 1);
    await renderFifty();
    await openRow(30);
    await within(rowOf(30)).findByText("Couldn't load this workout.");
    expect(within(rowOf(30)).getByText('Edit')).toBeTruthy();
    expect(within(rowOf(30)).getByRole('button', { name: 'Delete' })).toBeTruthy();
    const retry = within(rowOf(30)).getByRole('button', { name: 'Try again' });
    expect(retry.className).toContain('min-h-[44px]');

    await fireEvent.click(retry);
    await within(rowOf(30)).findByText('Test Lift 30');
    expect(within(rowOf(30)).queryByText("Couldn't load this workout.")).toBeNull();
    expect(detailGets(30)).toHaveLength(2);
  });

  it('two rows opened quickly: each answer lands in its own row, even when the first answers last', async () => {
    const letThroughA = hold(1);
    await renderFifty();
    await openRow(1);
    await vi.waitFor(() => expect(detailGets(1)).toHaveLength(1));
    await openRow(2);
    await within(rowOf(2)).findByText('Test Lift 2');

    letThroughA();
    await settle();
    // A answered last; B's row still shows B's exercise, and A's answer is not in it.
    expect(within(rowOf(2)).getByText('Test Lift 2')).toBeTruthy();
    expect(within(rowOf(2)).queryByText('Test Bench Press')).toBeNull();
    // A was closed while loading; it keeps its result and opens without a new request.
    await openRow(1);
    expect(within(rowOf(1)).getByText('Test Bench Press')).toBeTruthy();
    expect(within(rowOf(1)).queryByText('Test Lift 2')).toBeNull();
    expect(detailGets(1)).toHaveLength(1);
  });

  it('does not start a second request for a workout that is still loading', async () => {
    const letThrough = hold(30);
    await renderFifty();
    await openRow(30);
    await vi.waitFor(() => expect(detailGets(30)).toHaveLength(1));
    await openRow(30);
    await openRow(30);
    letThrough();
    await within(rowOf(30)).findByText('Test Lift 30');
    expect(detailGets(30)).toHaveLength(1);
  });

  it('a calendar tap loads the workout the same way', async () => {
    await renderHistory();
    const day = await screen.findByRole('button', { name: '3' });
    await vi.waitFor(() => expect((day as HTMLButtonElement).disabled).toBe(false));
    await fireEvent.click(day);
    await within(rowOf(1)).findByText('Test Bench Press');
    const asked = () => apiMock.mock.calls.filter(([p]) => p === '/workouts/1').length;
    expect(asked()).toBe(1);
    // Close it by its header and open it again: no new request.
    await openRow(1);
    await openRow(1);
    expect(asked()).toBe(1);
  });

  it('highlights the searched exercise name in an opened row', async () => {
    searchResult = [listItems[0]];
    await renderHistory();
    await typeSearch('bench');
    await vi.waitFor(() => expect(rowOf(2)).toBeNull());
    await openRow(1);
    const hit = await within(rowOf(1)).findByText('Bench', { selector: 'span' });
    expect(hit.className).toContain('text-green-400');
  });
});
