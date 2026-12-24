// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import { invalidateCache } from '$lib/api-cache.svelte';
import { showToast } from '$lib/toast';
import ProgramsPage from './+page.svelte';

// Real `$lib/api` and `cachedGet`; only the network (global fetch) and toasts are stubbed.
vi.mock('$lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('$app/env', () => ({ browser: true }));

const fetchMock = vi.fn();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Answers the page's GETs with empty data; POST /programs/import-pdf with `importReply`. */
function stubFetch(importReply: () => Response) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && String(url).endsWith('/programs/import-pdf')) return importReply();
    if (String(url).endsWith('/programs/active')) return json(null);
    return json([]);
  });
}

const importPosts = () =>
  fetchMock.mock.calls.filter(([url, init]) => String(url).endsWith('/programs/import-pdf') && init?.method === 'POST');

/** The "Import PDF" file input; it only renders once the program lists have loaded. */
const pdfInput = (container: HTMLElement) => container.querySelector('input[accept=".pdf"]') as HTMLInputElement | null;

/** Chooses a PDF in the page's file input. jsdom's File has no arrayBuffer, so the test file gets its own. */
async function choosePdf(container: HTMLElement) {
  await waitFor(() => expect(pdfInput(container)).not.toBeNull());
  const input = pdfInput(container)!;
  const file = new File(['%PDF-1.4'], 'program.pdf', { type: 'application/pdf' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode('%PDF-1.4').buffer });
  await fireEvent.change(input, { target: { files: [file] } });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.mocked(showToast).mockClear();
  vi.stubGlobal('fetch', fetchMock);
  localStorage.setItem('fitlocal_api_key', 'test-key');
  invalidateCache('/');
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Programs page PDF import', () => {
  it('sends the API key and the PDF content type, and shows the import summary', async () => {
    stubFetch(() => json({ name: 'Test Plan', daysImported: 3, exercisesImported: 12 }));
    const { container } = render(ProgramsPage);
    await choosePdf(container);

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('Imported "Test Plan" — 3 days, 12 exercises', 'success'),
    );
    const posts = importPosts();
    expect(posts).toHaveLength(1);
    const headers = posts[0][1].headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer test-key');
    expect(headers['Content-Type']).toBe('application/pdf');
    await waitFor(() => expect(pdfInput(container)!.disabled).toBe(false));
  });

  it('shows the server\'s own sentence when the import fails, and re-enables the input', async () => {
    stubFetch(() => json({ error: 'No text found' }, 400));
    const { container } = render(ProgramsPage);
    await choosePdf(container);

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('No text found', 'error'));
    expect(container.textContent).toContain('No text found');
    expect(importPosts()).toHaveLength(1);
    await waitFor(() => expect(pdfInput(container)!.disabled).toBe(false));
  });
});
