// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte';
import { invalidateCache, cachedGet } from '$lib/api-cache.svelte';
import { HEALTH_UPLOAD_MAX_MB } from '$lib/health-upload';
import ImportsCard from './ImportsCard.svelte';

// Only the network is stubbed: the real `api`, `cachedGet` and cache run.
vi.mock('$lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('$app/env', () => ({ browser: true }));

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const appleResult = {
  daysProcessed: 3, dateRange: '2026-12-01 to 2026-12-03', inserted: 2, updated: 1,
  latestByMetric: {}, missingMetrics: [],
};

/** Requests (url, init) made to a path ending in `suffix`. */
const callsTo = (suffix: string) => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(suffix));

function chooseFile(accept: string, file: File) {
  const input = document.querySelector(`input[type="file"][accept="${accept}"]`) as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  return { input, fire: () => fireEvent.change(input) };
}

// jsdom's File has no text() or arrayBuffer(); add them so the handlers can read the file.
function makeFile(content: string, name: string, type: string): File {
  const file = new File([content], name, { type });
  Object.defineProperty(file, 'text', { value: async () => content });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(content).buffer });
  return file;
}
const zip = () => makeFile('zipbytes', 'export.zip', 'application/zip');
const csv = () => makeFile('Date,Exercise\n', 'fitbod.csv', 'text/csv');

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  // A reader left by an earlier test refetches when the cache is cleared; let it, then forget those calls.
  fetchMock.mockImplementation(async () => jsonResponse([]));
  invalidateCache('/');
  fetchMock.mockReset();
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ImportsCard: Apple Health upload', () => {
  it('requests cached /health-snapshots again after a successful upload', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/health-snapshots')) return jsonResponse([]);
      if (url.endsWith('/health/import-apple')) return jsonResponse(appleResult);
      throw new Error(`unexpected request: ${url}`);
    });
    // A page that has the snapshots cached (and a live reader).
    cachedGet('/health-snapshots');
    await vi.waitFor(() => expect(callsTo('/health-snapshots')).toHaveLength(1));

    render(ImportsCard);
    await chooseFile('.zip', zip()).fire();

    expect(await screen.findByText(/Imported 3 days/)).toBeTruthy();
    await vi.waitFor(() => expect(callsTo('/health-snapshots')).toHaveLength(2));
  });

  it('sends the zip with the stored API key', async () => {
    localStorage.setItem('fitlocal_api_key', 'test-key');
    fetchMock.mockResolvedValue(jsonResponse(appleResult));
    render(ImportsCard);
    await chooseFile('.zip', zip()).fire();
    await screen.findByText(/Imported 3 days/);

    const [url, init] = callsTo('/health/import-apple')[0];
    expect(String(url)).toMatch(/\/api\/health\/import-apple$/);
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/zip');
    expect(init.headers.Authorization).toBe('Bearer test-key');
    expect(Object.prototype.toString.call(init.body)).toBe('[object ArrayBuffer]'); // not instanceof: jsdom and Node have separate ArrayBuffer classes
    expect(init.body.byteLength).toBe('zipbytes'.length);
  });

  it('sends nothing for a file over the size limit', async () => {
    const big = zip();
    Object.defineProperty(big, 'size', { value: (HEALTH_UPLOAD_MAX_MB + 1) * 1024 * 1024 });
    render(ImportsCard);
    await chooseFile('.zip', big).fire();

    expect(await screen.findByText(/over the 25 MB upload limit/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the server's sentence when the upload fails", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'Not a valid Apple Health export' }, 400));
    render(ImportsCard);
    await chooseFile('.zip', zip()).fire();
    expect(await screen.findByText('Not a valid Apple Health export')).toBeTruthy();
  });
});

describe('ImportsCard: offline upload', () => {
  it('shows one error toast, not two', async () => {
    const { showToast } = await import('$lib/toast');
    vi.mocked(showToast).mockClear();
    fetchMock.mockRejectedValue(new TypeError('Load failed'));
    render(ImportsCard);
    await chooseFile('.zip', zip()).fire();
    await screen.findByText(/offline/);
    expect(vi.mocked(showToast)).toHaveBeenCalledTimes(1);
  });
});

describe('ImportsCard: Fitbod import', () => {
  const fitbodAnswer = { message: 'ok', workoutsCreated: 2, setsCreated: 9, workoutsSkipped: 0, rowsSkippedInvalidDate: 0 };

  it('says what re-importing does', () => {
    render(ImportsCard);
    expect(
      screen.getByText('Upload a Fitbod CSV export to import workout history. Re-importing is safe: days that already have a workout are skipped.'),
    ).toBeTruthy();
  });

  it('shows the skipped days and rows with no valid date', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...fitbodAnswer, workoutsSkipped: 4, rowsSkippedInvalidDate: 3 }));
    render(ImportsCard);
    await chooseFile('.csv', csv()).fire();
    expect(
      await screen.findByText('Imported 2 workouts, 9 sets, skipped 4 days that already had a workout, 3 rows had no valid date'),
    ).toBeTruthy();
  });

  it('adds nothing when nothing was skipped', async () => {
    fetchMock.mockResolvedValue(jsonResponse(fitbodAnswer));
    render(ImportsCard);
    await chooseFile('.csv', csv()).fire();
    expect(await screen.findByText('Imported 2 workouts, 9 sets')).toBeTruthy();
  });

  it('clears the file input so the same file can be chosen again', async () => {
    fetchMock.mockResolvedValue(jsonResponse(fitbodAnswer));
    render(ImportsCard);
    const { input, fire } = chooseFile('.csv', csv());
    const valueSetter = vi.spyOn(input, 'value', 'set');
    await fire();
    await screen.findByText(/Imported 2 workouts/);
    expect(valueSetter).toHaveBeenCalledWith('');
  });
});
