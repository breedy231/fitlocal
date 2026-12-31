// @vitest-environment jsdom
// Pins what the History page does today (rows, expand, single and bulk delete,
// edit-mode selection, search, calendar tap) so later changes to it show up as
// test failures. All data is made up. The detail request counts are pinned in
// "History opening a workout", and stale searches, fresh list data and the
// empty/failed messages in "History list matches the search, fresh data and
// failures"; paging to older workouts (a stub IntersectionObserver, 120 made-up
// workouts) in "History reaches older workouts", all at the end of this file.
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
// Exercise names a workout's detail has now (ids above 1), to show a refreshed detail.
let renamed = new Map<number, string>();
const detailFor = (id: number) => {
  const item = currentList.find(w => w.id === id)!;
  const exercises =
    id === 1
      ? [
          { id: 11, workoutId: 1, exerciseId: 101, displayOrder: 0, supersetGroup: null, restSeconds: 90, exercise: exRef(101, 'Test Bench Press'), sets: [aSet(1, 11, 8, true), aSet(2, 11, 7, true)] },
          { id: 12, workoutId: 1, exerciseId: 102, displayOrder: 1, supersetGroup: null, restSeconds: 90, exercise: exRef(102, 'Test Cable Fly'), sets: [aSet(3, 12, 12, true), aSet(4, 12, 11, false)] },
        ]
      : [{ id: id * 10, workoutId: id, exerciseId: 200 + id, displayOrder: 0, supersetGroup: null, restSeconds: 90, exercise: exRef(200 + id, renamed.get(id) ?? `Test Lift ${id}`), sets: [aSet(id * 100, id * 10, 5, true)] }];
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
// Search answers by search text (searchResult is the fallback), with gates and failures.
let searchBy = new Map<string, typeof listItems>();
let searchGates = new Map<string, Promise<void>>();
let searchFailures = new Map<string, number>();
// GET /workouts waits for this promise, or fails this many more times.
let listGate: Promise<void> | null = null;
let listFailures = 0;
// Later pages (limit and offset in the path): held until this promise resolves, or failing this many more times.
let pageGate: Promise<void> | null = null;
let pageFailures = 0;
const PAGE = 50;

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
    if (path === '/workouts') {
      if (listFailures > 0) {
        listFailures--;
        throw new Error('Server said no');
      }
      // Like the real server: one page of 50.
      return listGate ? listGate.then(() => currentList.slice(0, PAGE)) : currentList.slice(0, PAGE);
    }
    const paged = path.match(/^\/workouts\?limit=(\d+)&offset=(\d+)(?:&exerciseName=(.*))?$/);
    if (paged) {
      const limit = Number(paged[1]);
      const offset = Number(paged[2]);
      const all = paged[3] === undefined ? currentList : (searchBy.get(decodeURIComponent(paged[3])) ?? searchResult);
      const reply = () => {
        if (pageFailures > 0) {
          pageFailures--;
          throw new Error('Server said no');
        }
        return all.slice(offset, offset + limit);
      };
      return pageGate ? pageGate.then(reply) : reply();
    }
    if (path.startsWith('/workouts?exerciseName=')) {
      const term = decodeURIComponent(path.slice('/workouts?exerciseName='.length));
      const answer = searchBy.get(term) ?? searchResult;
      const gate = searchGates.get(term);
      // The gate comes first, so a held request can still fail once it is let through.
      const reply = () => {
        const failsLeft = searchFailures.get(term) ?? 0;
        if (failsLeft > 0) {
          searchFailures.set(term, failsLeft - 1);
          throw new Error('Server said no');
        }
        return answer.slice(0, PAGE);
      };
      return gate ? gate.then(reply) : reply();
    }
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
  renamed = new Map();
  searchBy = new Map();
  searchGates = new Map();
  searchFailures = new Map();
  listGate = null;
  listFailures = 0;
  pageGate = null;
  pageFailures = 0;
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
    expect(screen.getByText('Delete 2 Workouts')).toBeTruthy();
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

  it('rows hidden by a search are not counted or sent', async () => {
    searchResult = [listItems[0]]; // the search shows row 1 only
    await renderHistory();
    await selectRows(1, 3);
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected (2)');

    await typeSearch('bench');
    await vi.waitFor(() => expect(rowOf(3)).toBeNull());
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected (1)');
    await fireEvent.click(bulkBar());
    expect(screen.getByText('Delete 1 workout? This cannot be undone.')).toBeTruthy();
    expect(screen.getByText('Delete 1 Workout')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Delete 1' }));
    await vi.waitFor(() => expect(rowOf(1)).toBeNull());
    const calls = deleteCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('/workouts/bulk');
    expect(calls[0][1]).toEqual({ ids: [1] });
  });

  it('clearing the search shows a hidden selected row selected again', async () => {
    searchResult = [listItems[0]];
    await renderHistory();
    await selectRows(1, 3);
    await typeSearch('bench');
    await vi.waitFor(() => expect(rowOf(3)).toBeNull());
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected (1)');

    await typeSearch('');
    await vi.waitFor(() => expect(rowOf(3)).toBeTruthy());
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected (2)');
  });

  it('when every selected row is hidden the button is disabled with no count', async () => {
    searchResult = [listItems[1]]; // row 2 only; 1 and 3 are selected
    await renderHistory();
    await selectRows(1, 3);
    await typeSearch('fly');
    await vi.waitFor(() => expect(rowOf(1)).toBeNull());
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected');
    expect(bulkBar().disabled).toBe(true);
  });

  it('if a search hides every selected row under the open dialog, Confirm is disabled and sends nothing', async () => {
    searchResult = [listItems[1]];
    await renderHistory();
    await selectRows(1, 3);
    await fireEvent.click(bulkBar());
    await typeSearch('fly');
    await vi.waitFor(() => expect(screen.getByText('Delete 0 workouts? This cannot be undone.')).toBeTruthy());
    const confirm = screen.getByRole('button', { name: 'Delete 0' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await fireEvent.click(confirm);
    expect(deleteCalls()).toHaveLength(0);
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

describe('History list matches the search, fresh data and failures', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const searchPath = (term: string) => `/workouts?exerciseName=${encodeURIComponent(term)}`;
  const searchCalls = (term: string) => apiMock.mock.calls.filter(([p]) => p === searchPath(term)).length;
  const listCalls = () => apiMock.mock.calls.filter(([p]) => p === '/workouts').length;
  const detailCalls = (id: number) => apiMock.mock.calls.filter(([p]) => p === `/workouts/${id}`).length;
  const clearButton = () => searchBox().parentElement!.querySelector('button') as HTMLButtonElement;
  const spinnerShowing = () => searchBox().parentElement!.querySelector('.animate-spin') !== null;
  /** Hold back the search answer for a term; call the returned function to let it through. */
  function holdSearch(term: string) {
    let letThrough!: () => void;
    searchGates.set(term, new Promise<void>(resolve => { letThrough = resolve; }));
    return letThrough;
  }
  const newItem = { ...base, id: 4, date: dateOf(3), notes: 'fresh day', exerciseCount: 1, setCount: 1, completedSetCount: 1 };
  function renderWithoutWaiting() {
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => serve(path, options));
    return render(HistoryPage);
  }

  it('the box and the clear button are found by their labels', async () => {
    await renderHistory();
    expect(screen.getByRole('textbox', { name: 'Search by exercise name' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    await typeSearch('row');
    const clear = screen.getByRole('button', { name: 'Clear search' });
    expect(clear.className).toContain('w-11');
    expect(clear.className).toContain('h-11');
    expect(clear.className).toContain('right-0');
    // Let the search finish so no timer outlives this test.
    await vi.waitFor(() => expect(searchCalls('row')).toBe(1));
    await vi.waitFor(() => expect(spinnerShowing()).toBe(false));
  });

  it('while a search is pending the spinner and the clear button do not share a spot', async () => {
    searchBy.set('cable', [listItems[1]]);
    const letCable = holdSearch('cable');
    await renderHistory();
    await typeSearch('cable');
    await vi.waitFor(() => expect(searchCalls('cable')).toBe(1));
    expect(spinnerShowing()).toBe(true);
    const spinner = searchBox().parentElement!.querySelector('.animate-spin')!.parentElement as HTMLElement;
    expect(spinner.className).not.toContain('right-3');
    expect(clearButton().className).not.toContain('right-3');
    expect(spinner.className).toContain('right-11');
    expect(searchBox().className).toContain('pr-20');
    letCable();
    await vi.waitFor(() => expect(spinnerShowing()).toBe(false));
  });

  it('an older search answer arriving last changes neither the list nor the spinner', async () => {
    searchBy.set('ben', [listItems[2]]);
    searchBy.set('bench', [listItems[0]]);
    const letBen = holdSearch('ben');
    await renderHistory();
    await typeSearch('ben');
    await vi.waitFor(() => expect(searchCalls('ben')).toBe(1));
    await typeSearch('bench');
    await vi.waitFor(() => expect(rowOf(2)).toBeNull());
    expect(rowOf(1)).toBeTruthy();
    expect(rowOf(3)).toBeNull();

    letBen();
    await settle();
    expect(searchBox().value).toBe('bench');
    expect(rowOf(1)).toBeTruthy();
    expect(rowOf(3)).toBeNull();
  });

  it('an older answer that comes first leaves the list and the spinner alone until the newer one', async () => {
    searchBy.set('ben', [listItems[2]]);
    searchBy.set('bench', [listItems[0]]);
    const letBen = holdSearch('ben');
    const letBench = holdSearch('bench');
    await renderHistory();
    await typeSearch('ben');
    await vi.waitFor(() => expect(searchCalls('ben')).toBe(1));
    await typeSearch('bench');
    await vi.waitFor(() => expect(searchCalls('bench')).toBe(1));

    letBen();
    await settle();
    expect(rowOf(2)).toBeTruthy(); // still the full list: nothing from "ben" was shown
    expect(spinnerShowing()).toBe(true);

    letBench();
    await vi.waitFor(() => expect(rowOf(2)).toBeNull());
    expect(rowOf(1)).toBeTruthy();
    expect(spinnerShowing()).toBe(false);
  });

  it('an older search answering while the next text is still waiting on its pause changes nothing', async () => {
    searchBy.set('ben', [listItems[2]]);
    const letBen = holdSearch('ben');
    await renderHistory();
    await typeSearch('ben');
    await vi.waitFor(() => expect(searchCalls('ben')).toBe(1));
    await typeSearch('bench'); // its pause has not run out yet
    letBen();
    await settle();
    expect(searchCalls('bench')).toBe(0);
    expect(searchBox().value).toBe('bench');
    expect(rowOf(2)).toBeTruthy(); // not the "ben" results: the box has moved on
    expect(rowOf(3)).toBeTruthy();
    expect(rowOf(1)).toBeTruthy();
  });

  it('an older search that fails after a newer one answered shows no error', async () => {
    searchBy.set('bench', [listItems[0]]);
    searchFailures.set('ben', 1);
    const letBen = holdSearch('ben');
    await renderHistory();
    await typeSearch('ben');
    await vi.waitFor(() => expect(searchCalls('ben')).toBe(1));
    await typeSearch('bench');
    await vi.waitFor(() => expect(rowOf(2)).toBeNull());
    letBen();
    await settle();
    expect(screen.queryByText("Couldn't load your workouts.")).toBeNull();
    expect(rowOf(1)).toBeTruthy();
  });

  it('clearing the box cancels a search still waiting on its pause', async () => {
    await renderHistory();
    await typeSearch('bench');
    await fireEvent.click(clearButton());
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(searchCalls('bench')).toBe(0);
    expect(rowOf(1)).toBeTruthy();
    expect(spinnerShowing()).toBe(false);
  });

  it('clearing the box ignores a search that was already sent', async () => {
    searchBy.set('bench', [listItems[0]]);
    const letBench = holdSearch('bench');
    await renderHistory();
    await typeSearch('bench');
    await vi.waitFor(() => expect(searchCalls('bench')).toBe(1));
    await fireEvent.click(clearButton());
    expect(spinnerShowing()).toBe(false);
    letBench();
    await settle();
    expect(searchBox().value).toBe('');
    expect(rowOf(2)).toBeTruthy();
    expect(rowOf(3)).toBeTruthy();
  });

  it('a failed search says so and drops the earlier results; Try again repeats it', async () => {
    searchBy.set('fly', [listItems[1]]);
    searchBy.set('flyx', [listItems[0]]);
    await renderHistory();
    await typeSearch('fly');
    await vi.waitFor(() => expect(rowOf(1)).toBeNull());
    expect(rowOf(2)).toBeTruthy();

    searchFailures.set('flyx', 1);
    await typeSearch('flyx');
    await screen.findByText("Couldn't load your workouts.");
    expect(rowOf(2)).toBeNull();
    expect(screen.queryByText(/No workouts match/)).toBeNull();
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry.className).toContain('min-h-[44px]');

    await fireEvent.click(retry);
    await vi.waitFor(() => expect(rowOf(1)).toBeTruthy());
    expect(searchCalls('flyx')).toBe(2);
    expect(screen.queryByText("Couldn't load your workouts.")).toBeNull();
  });

  it('clearing the box after a failed search brings back the full list with no message', async () => {
    searchFailures.set('fly', 1);
    await renderHistory();
    await typeSearch('fly');
    await screen.findByText("Couldn't load your workouts.");
    await fireEvent.click(clearButton());
    await vi.waitFor(() => expect(rowOf(1)).toBeTruthy());
    expect(rowOf(3)).toBeTruthy();
    expect(screen.queryByText("Couldn't load your workouts.")).toBeNull();
  });

  it('Try again shows it is working, and a second failure leaves the message in place', async () => {
    searchFailures.set('fly', 2);
    await renderHistory();
    await typeSearch('fly');
    await screen.findByText("Couldn't load your workouts.");
    const letThrough = holdSearch('fly');
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    const busy = await screen.findByRole('button', { name: 'Trying again…' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    letThrough();
    await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByText("Couldn't load your workouts.")).toBeTruthy();
    expect(searchCalls('fly')).toBe(2);
  });

  it('a first load that fails says so instead of "No workout history yet."; Try again shows the list', async () => {
    listFailures = 1;
    renderWithoutWaiting();
    await screen.findByText("Couldn't load your workouts.");
    expect(screen.queryByText('No workout history yet.')).toBeNull();
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry.className).toContain('min-h-[44px]');

    await fireEvent.click(retry);
    await screen.findByText(labelOf(3));
    expect(rowOf(2)).toBeTruthy();
    expect(screen.queryByText("Couldn't load your workouts.")).toBeNull();
    expect(listCalls()).toBe(2);
  });

  it('a search with no matches names the text', async () => {
    searchResult = [];
    await renderHistory();
    await typeSearch('zzz');
    await screen.findByText('No workouts match "zzz".');
    expect(screen.queryByText('No workout history yet.')).toBeNull();
    expect(screen.queryByText("Couldn't load your workouts.")).toBeNull();
  });

  it('a list that really is empty still says "No workout history yet."', async () => {
    currentList = [];
    renderWithoutWaiting();
    await screen.findByText('No workout history yet.');
    expect(screen.queryByText("Couldn't load your workouts.")).toBeNull();
  });

  it('a failed refresh with the list on screen stays silent', async () => {
    await renderHistory();
    listFailures = 1;
    invalidateCache('/workouts'); // drops the cache; the page keeps what it shows
    await settle();
    expect(screen.queryByText("Couldn't load your workouts.")).toBeNull();
    expect(rowOf(1)).toBeTruthy();
  });

  it('a list cached over a minute ago is shown, then replaced by the new answer', async () => {
    const first = renderWithoutWaiting();
    await screen.findByText(labelOf(3));
    first.unmount();

    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      currentList = [newItem, ...listItems];
      render(HistoryPage);
      expect(rowOf(1)).toBeTruthy(); // the cached list, straight away
      await vi.waitFor(() => expect(rowOf(4)).toBeTruthy());
      expect(rowOf(3)).toBeTruthy();
    } finally {
      clock.mockRestore();
    }
  });

  it('a refresh during a search leaves the results alone; clearing shows the new list', async () => {
    searchBy.set('fly', [listItems[1]]);
    await renderHistory();
    await typeSearch('fly');
    await vi.waitFor(() => expect(rowOf(1)).toBeNull());

    currentList = [newItem, ...listItems];
    invalidateCache('/workouts');
    await vi.waitFor(() => expect(listCalls()).toBe(2));
    await settle();
    expect(rowOf(4)).toBeNull();
    expect(rowOf(2)).toBeTruthy();
    expect(rowOf(1)).toBeNull();

    await fireEvent.click(clearButton());
    await vi.waitFor(() => expect(rowOf(4)).toBeTruthy());
    expect(rowOf(1)).toBeTruthy();
  });

  it('new list data re-requests the open row and keeps its old detail until the new one arrives', async () => {
    await renderHistory();
    await openRow(2);
    await within(rowOf(2)).findByText('Test Lift 2');

    renamed.set(2, 'Renamed Lift');
    let release!: () => void;
    gates.set(2, new Promise<void>(resolve => { release = resolve; }));
    invalidateCache('/workouts');
    await vi.waitFor(() => expect(detailCalls(2)).toBe(2));
    expect(within(rowOf(2)).getByText('Test Lift 2')).toBeTruthy();
    expect(rowOf(2).querySelector('.animate-spin')).toBeNull();

    release();
    await within(rowOf(2)).findByText('Renamed Lift');
    expect(within(rowOf(2)).queryByText('Test Lift 2')).toBeNull();
  });

  it('a list refresh while the open row is still loading does not leave it spinning', async () => {
    let release!: () => void;
    gates.set(2, new Promise<void>(resolve => { release = resolve; }));
    await renderHistory();
    await openRow(2);
    await vi.waitFor(() => expect(detailCalls(2)).toBe(1));

    renamed.set(2, 'Renamed Lift');
    invalidateCache('/workouts');
    await vi.waitFor(() => expect(detailCalls(2)).toBe(2)); // the first answer is now out of date
    release();
    await within(rowOf(2)).findByText('Renamed Lift');
    expect(rowOf(2).querySelector('.animate-spin')).toBeNull();
  });

  it('a late search answer that still lists a row deleted meanwhile does not show it', async () => {
    searchBy.set('fly', [listItems[1], listItems[2]]);
    const letFly = holdSearch('fly');
    await renderHistory();
    await typeSearch('fly');
    await vi.waitFor(() => expect(searchCalls('fly')).toBe(1));
    await openRow(2);
    await fireEvent.click(await within(rowOf(2)).findByRole('button', { name: 'Delete' }));
    await fireEvent.click(within(singleDialog()).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(rowOf(2)).toBeNull());

    letFly();
    await vi.waitFor(() => expect(rowOf(1)).toBeNull()); // the search answer replaced the full list
    expect(rowOf(2)).toBeNull();
    expect(rowOf(3)).toBeTruthy();
  });

  it('if the open row cannot be refreshed, its old sets stay under a note with Try again', async () => {
    await renderHistory();
    await openRow(2);
    await within(rowOf(2)).findByText('Test Lift 2');

    renamed.set(2, 'Renamed Lift');
    detailFailures.set(2, 1);
    invalidateCache('/workouts');
    await within(rowOf(2)).findByText("Couldn't refresh this workout.");
    expect(within(rowOf(2)).getByText('Test Lift 2')).toBeTruthy();

    await fireEvent.click(within(rowOf(2)).getByRole('button', { name: 'Try again' }));
    await within(rowOf(2)).findByText('Renamed Lift');
    expect(within(rowOf(2)).queryByText("Couldn't refresh this workout.")).toBeNull();
  });

  it('a closed row whose detail was stored asks again when opened after a refresh', async () => {
    await renderHistory();
    await openRow(2);
    await within(rowOf(2)).findByText('Test Lift 2');
    await openRow(2); // close
    renamed.set(2, 'Renamed Lift');
    invalidateCache('/workouts');
    await vi.waitFor(() => expect(listCalls()).toBe(2));
    await settle();
    expect(detailCalls(2)).toBe(1); // closed rows are not requested
    await openRow(2);
    await within(rowOf(2)).findByText('Renamed Lift');
    expect(detailCalls(2)).toBe(2);
  });

  it('selected rows that are gone from the new list leave the selection', async () => {
    await renderHistory();
    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await fireEvent.click(rowHeader(1));
    await fireEvent.click(rowHeader(3));
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected (2)');

    currentList = [listItems[0], listItems[1]];
    invalidateCache('/workouts');
    await vi.waitFor(() => expect(rowOf(3)).toBeNull());
    expect(bulkBar().textContent?.trim()).toBe('Delete Selected (1)');
  });

  it('a deleted row does not come back when a list requested before the delete arrives', async () => {
    await renderHistory();
    let release!: () => void;
    listGate = new Promise<void>(resolve => { release = resolve; });
    invalidateCache('/workouts'); // the refresh is on its way, still holding row 2
    await vi.waitFor(() => expect(listCalls()).toBe(2));

    await openRow(2);
    await fireEvent.click(await within(rowOf(2)).findByRole('button', { name: 'Delete' }));
    await fireEvent.click(within(singleDialog()).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(rowOf(2)).toBeNull());

    release();
    await settle();
    expect(rowOf(2)).toBeNull();
    expect(rowOf(1)).toBeTruthy();
    expect(rowOf(3)).toBeTruthy();
  });
});

describe('History reaches older workouts', () => {
  // Stand-in for the browser's IntersectionObserver: a test says when the empty marker
  // after the last row is near the screen.
  class FakeObserver {
    static all: FakeObserver[] = [];
    disconnected = false;
    targets = new Set<Element>();
    constructor(public callback: IntersectionObserverCallback, public options?: IntersectionObserverInit) {
      FakeObserver.all.push(this);
    }
    observe(el: Element) { this.targets.add(el); }
    unobserve(el: Element) { this.targets.delete(el); }
    disconnect() { this.disconnected = true; this.targets.clear(); }
    takeRecords() { return []; }
  }
  const live = () => FakeObserver.all.filter(o => !o.disconnected && o.targets.size > 0);
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  /** The marker comes near the screen. */
  async function reachEnd() {
    for (const o of live()) {
      o.callback(
        [...o.targets].map(target => ({ isIntersecting: true, target }) as unknown as IntersectionObserverEntry),
        o as unknown as IntersectionObserver,
      );
    }
    await settle();
  }
  const rowIds = () => [...document.querySelectorAll('[id^="workout-"]')].map(e => Number(e.id.slice('workout-'.length)));
  const pagePaths = () => apiMock.mock.calls.map(([p]) => p as string).filter(p => p.startsWith('/workouts?limit='));
  const failedBox = "Couldn't load older workouts.";
  const clearSearchBox = () => fireEvent.click(searchBox().parentElement!.querySelector('button') as HTMLButtonElement);
  const dayButton = async (name: string) => {
    const day = await screen.findByRole('button', { name });
    await vi.waitFor(() => expect((day as HTMLButtonElement).disabled).toBe(false));
    return day;
  };

  // 120 workouts, newest first: ids 120..1. Ids 120..12 are on day 3, id 11 alone on day 2,
  // ids 10..1 on day 1; so number 110 in the list (id 11) is the only one of its date.
  const made = (id: number) => ({
    ...base, id, date: dateOf(id >= 12 ? 3 : id === 11 ? 2 : 1), notes: `note ${id}`, exerciseCount: 1, setCount: 1, completedSetCount: 1,
  });
  const many = Array.from({ length: 120 }, (_, i) => made(120 - i));
  // 60 search matches, with ids of their own so a test can tell them from the full list.
  const matches = Array.from({ length: 60 }, (_, i) => made(500 - i));

  /** Render with the 120 workouts (many rows share a date, so wait for the newest one by id). */
  async function renderMany() {
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => serve(path, options));
    render(HistoryPage);
    await vi.waitFor(() => expect(rowOf(120)).toBeTruthy());
  }

  beforeEach(() => {
    FakeObserver.all = [];
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    currentList = many;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for offset 50, then 100, then nothing more, and shows all 120 rows once', async () => {
    await renderMany();
    expect(rowIds()).toHaveLength(50);
    expect(pagePaths()).toEqual([]);

    await reachEnd();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(100));
    expect(pagePaths()).toEqual(['/workouts?limit=50&offset=50']);

    await reachEnd();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(120));
    expect(pagePaths()).toEqual(['/workouts?limit=50&offset=50', '/workouts?limit=50&offset=100']);

    await reachEnd();
    await settle();
    expect(pagePaths()).toHaveLength(2);
    expect(rowIds()).toEqual(many.map(w => w.id));
    expect(live()).toHaveLength(0); // nothing left to watch for
  });

  it('asks for one page at a time', async () => {
    let release!: () => void;
    pageGate = new Promise<void>(resolve => { release = resolve; });
    await renderMany();
    await reachEnd();
    await reachEnd();
    await reachEnd();
    expect(pagePaths()).toHaveLength(1);
    release();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(100));
    expect(pagePaths()).toHaveLength(1);
  });

  it('shows the existing spinner while a page loads', async () => {
    let release!: () => void;
    pageGate = new Promise<void>(resolve => { release = resolve; });
    await renderMany();
    expect(document.querySelector('.animate-spin')).toBeNull();
    await reachEnd();
    await vi.waitFor(() => expect(document.querySelector('.animate-spin')).not.toBeNull());
    release();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(100));
    await vi.waitFor(() => expect(document.querySelector('.animate-spin')).toBeNull());
  });

  it('does nothing without IntersectionObserver', async () => {
    vi.unstubAllGlobals();
    const saved = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    try {
      await renderMany();
      await settle();
      expect(rowIds()).toHaveLength(50);
      expect(pagePaths()).toEqual([]);
    } finally {
      (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = saved;
    }
  });

  it('lets go of the observer when the page closes', async () => {
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => serve(path, options));
    const view = render(HistoryPage);
    await vi.waitFor(() => expect(rowOf(120)).toBeTruthy());
    await vi.waitFor(() => expect(live().length).toBeGreaterThan(0));
    view.unmount();
    expect(live()).toHaveLength(0);
  });

  it('with one of 100 loaded rows deleted: 99 stay after the refresh, and the next page asks for offset 99', async () => {
    await renderMany();
    await reachEnd();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(100));

    await openRow(118);
    await fireEvent.click(await within(rowOf(118)).findByRole('button', { name: 'Delete' }));
    await fireEvent.click(within(singleDialog()).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(rowOf(118)).toBeNull());
    // What the real api() does after a DELETE: the server's list is shorter and the first page is asked for again.
    currentList = many.filter(w => w.id !== 118);
    invalidateCache('/workouts');
    await settle();
    expect(rowIds()).toHaveLength(99);
    expect(new Set(rowIds()).size).toBe(99);

    await reachEnd();
    await vi.waitFor(() => expect(pagePaths()).toContain('/workouts?limit=50&offset=99'));
    await vi.waitFor(() => expect(rowIds()).toHaveLength(119));
  });

  it('a calendar tap on a day that is not loaded loads pages until it is, then opens it', async () => {
    await renderMany();
    expect(rowOf(11)).toBeNull();
    await fireEvent.click(await dayButton('2'));
    await vi.waitFor(() => expect(rowOf(11)).toBeTruthy());
    await within(rowOf(11)).findByText('Test Lift 11');
    expect(pagePaths()).toEqual(['/workouts?limit=50&offset=50', '/workouts?limit=50&offset=100']);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('a calendar tap during a search clears it and then reaches the day', async () => {
    searchBy.set('fly', matches);
    await renderMany();
    await typeSearch('fly');
    await vi.waitFor(() => expect(rowOf(500)).toBeTruthy());
    await fireEvent.click(await dayButton('2'));
    await vi.waitFor(() => expect(rowOf(11)).toBeTruthy());
    await within(rowOf(11)).findByText('Test Lift 11');
    expect(searchBox().value).toBe('');
    expect(pagePaths().every(p => !p.includes('exerciseName'))).toBe(true);
  });

  it('a calendar tap stops when the last loaded date is already before the day', async () => {
    // Day 2 is on the calendar but its workout is not in the list: the list jumps from day 3 to day 1.
    currentList = many.map(w => (w.id === 11 ? { ...w, date: dateOf(1) } : w));
    await renderMany();
    await fireEvent.click(await dayButton('2'));
    await settle();
    // Page 2 (offset 50) still ends on day 3; page 3 (offset 100) ends on day 1, before day 2: stop there.
    expect(pagePaths()).toEqual(['/workouts?limit=50&offset=50', '/workouts?limit=50&offset=100']);
    expect(rowIds()).toHaveLength(120);
    expect(document.querySelector('[aria-label="Loading workout"]')).toBeNull();
    expect(unexpectedPaths).toEqual([]);
  });

  it('a search starting cancels a calendar tap that is still loading', async () => {
    let release!: () => void;
    pageGate = new Promise<void>(resolve => { release = resolve; });
    searchBy.set('fly', [made(120)]);
    await renderMany();
    await fireEvent.click(await dayButton('2'));
    await vi.waitFor(() => expect(pagePaths()).toHaveLength(1));
    await typeSearch('fly');
    await vi.waitFor(() => expect(rowIds()).toEqual([120]));
    release();
    await settle();
    expect(pagePaths()).toHaveLength(1);
    expect(rowIds()).toEqual([120]);
  });

  it('a search with 60 matches loads its second page with the search in it', async () => {
    searchBy.set('fly', matches);
    await renderMany();
    await typeSearch('fly');
    await vi.waitFor(() => expect(rowOf(500)).toBeTruthy());
    await reachEnd();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(60));
    expect(pagePaths()).toEqual(['/workouts?limit=50&offset=50&exerciseName=fly']);
    await reachEnd();
    await settle();
    expect(pagePaths()).toHaveLength(1); // 10 rows is a short page: the last one
  });

  it('clearing a search that had 60 matches shows exactly the first page; the next request says offset 50', async () => {
    searchBy.set('fly', matches);
    await renderMany();
    await typeSearch('fly');
    await vi.waitFor(() => expect(rowOf(500)).toBeTruthy());
    await reachEnd();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(60));

    await clearSearchBox();
    await vi.waitFor(() => expect(rowIds()).toEqual(many.slice(0, 50).map(w => w.id)));
    await reachEnd();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(100));
    expect(pagePaths().at(-1)).toBe('/workouts?limit=50&offset=50');
  });

  it('a full list paged to 100, searched and cleared, starts again from the first page', async () => {
    searchBy.set('fly', [made(120)]);
    await renderMany();
    await reachEnd();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(100));
    await typeSearch('fly');
    await vi.waitFor(() => expect(rowIds()).toEqual([120]));
    await clearSearchBox();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(50));
    await reachEnd();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(100));
    expect(pagePaths().at(-1)).toBe('/workouts?limit=50&offset=50');
  });

  it('a page of an old search that arrives after the search changed is dropped', async () => {
    searchBy.set('ben', matches);
    searchBy.set('bench', [made(119)]);
    await renderMany();
    await typeSearch('ben');
    await vi.waitFor(() => expect(rowOf(500)).toBeTruthy());
    let release!: () => void;
    pageGate = new Promise<void>(resolve => { release = resolve; });
    await reachEnd();
    await vi.waitFor(() => expect(pagePaths()).toHaveLength(1));
    await typeSearch('bench');
    await vi.waitFor(() => expect(rowIds()).toEqual([119]));
    release();
    await settle();
    expect(rowIds()).toEqual([119]);
  });

  it('a search during a page load, then clearing it, still lets the list load its next page', async () => {
    searchBy.set('fly', [made(500)]);
    let release!: () => void;
    pageGate = new Promise<void>(resolve => { release = resolve; });
    await renderMany();
    await reachEnd();
    await vi.waitFor(() => expect(pagePaths()).toHaveLength(1));
    await typeSearch('fly');
    await vi.waitFor(() => expect(rowIds()).toEqual([500]));
    await clearSearchBox();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(50));
    release(); // the old page answers now and is dropped
    await settle();
    expect(rowIds()).toHaveLength(50);
    pageGate = null;
    await reachEnd();
    await vi.waitFor(() => expect(rowIds()).toHaveLength(100));
    expect(pagePaths()).toEqual(['/workouts?limit=50&offset=50', '/workouts?limit=50&offset=50']);
  });

  it('a failed page of a search keeps the results; Try again asks for that page with the text encoded', async () => {
    searchBy.set('a&b', matches);
    await renderMany();
    await typeSearch('a&b');
    await vi.waitFor(() => expect(rowOf(500)).toBeTruthy());
    pageFailures = 1;
    await reachEnd();
    await screen.findByText(failedBox);
    expect(rowIds()).toHaveLength(50);
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(rowIds()).toHaveLength(60));
    expect(pagePaths()).toEqual(['/workouts?limit=50&offset=50&exerciseName=a%26b', '/workouts?limit=50&offset=50&exerciseName=a%26b']);
  });

  it('a calendar tap that hits a failed page says so, and Try again goes on to the day', async () => {
    pageFailures = 1;
    await renderMany();
    await fireEvent.click(await dayButton('2'));
    await screen.findByText(failedBox);
    expect(rowOf(11)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(rowOf(11)).toBeTruthy());
    await within(rowOf(11)).findByText('Test Lift 11');
    expect(screen.queryByText(failedBox)).toBeNull();
    expect(pagePaths()).toEqual([
      '/workouts?limit=50&offset=50',
      '/workouts?limit=50&offset=50',
      '/workouts?limit=50&offset=100',
    ]);
  });

  it('a page asked for before a delete is dropped, and the next one counts the rows left', async () => {
    let release!: () => void;
    pageGate = new Promise<void>(resolve => { release = resolve; });
    await renderMany();
    await openRow(119);
    await within(rowOf(119)).findByText('Test Lift 119');
    await reachEnd();
    await vi.waitFor(() => expect(pagePaths()).toHaveLength(1));
    await fireEvent.click(within(rowOf(119)).getByRole('button', { name: 'Delete' }));
    await fireEvent.click(within(singleDialog()).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(rowOf(119)).toBeNull());
    currentList = many.filter(w => w.id !== 119);
    pageGate = null;
    release(); // the first page answer (chosen with the old count) arrives late
    await settle();
    expect(rowIds()).toHaveLength(49);
    await reachEnd();
    await vi.waitFor(() => expect(pagePaths()).toContain('/workouts?limit=50&offset=49'));
    await vi.waitFor(() => expect(rowIds()).toHaveLength(99));
  });

  it('a failed second page keeps the rows, says so, and Try again loads it', async () => {
    pageFailures = 1;
    await renderMany();
    await reachEnd();
    const box = await screen.findByText(failedBox);
    expect(rowIds()).toHaveLength(50);
    const again = screen.getByRole('button', { name: 'Try again' });
    expect(again.className).toContain('min-h-[44px]');
    // No retry by itself, however often the end comes near.
    await reachEnd();
    await settle();
    expect(pagePaths()).toHaveLength(1);

    await fireEvent.click(again);
    await vi.waitFor(() => expect(rowIds()).toHaveLength(100));
    expect(pagePaths()).toEqual(['/workouts?limit=50&offset=50', '/workouts?limit=50&offset=50']);
    expect(box.isConnected).toBe(false);
    expect(screen.queryByText(failedBox)).toBeNull();
  });
});

describe('History open row buttons are thumb-sized', () => {
  it('Edit and Delete are at least 44px tall and centre their text', async () => {
    await renderHistory();
    await openRow(1);
    const row = within(rowOf(1));
    const edit = await row.findByRole('link', { name: 'Edit' });
    const del = row.getByRole('button', { name: 'Delete' });
    for (const el of [edit, del]) {
      expect(el.classList.contains('min-h-[44px]')).toBe(true);
      expect(el.classList.contains('flex')).toBe(true);
      expect(el.classList.contains('items-center')).toBe(true);
      expect(el.classList.contains('justify-center')).toBe(true);
    }
  });
});
