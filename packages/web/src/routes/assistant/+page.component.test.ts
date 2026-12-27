// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte';
import { cachedGet, invalidateCache } from '$lib/api-cache.svelte';
import AssistantPage from './+page.svelte';

// Only the network is stubbed: the real `api`, `cachedGet` and cache run.
vi.mock('$lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('$app/env', () => ({ browser: true }));

const fetchMock = vi.fn();

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

/** A chat answer as the server's event stream: one `data:` line per event. */
function eventStream(events: unknown[]): Response {
  const text = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const callsTo = (suffix: string) => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(suffix));

/** Mounts the page with /goals/weekly-progress cached, sends one message, waits for the reply to finish, and returns how many times that path had been requested before sending. */
async function chat(events: unknown[]): Promise<number> {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/assistant/history')) return json({ conversationId: null, messages: [] });
    if (url.endsWith('/assistant/chat')) return eventStream(events);
    if (url.endsWith('/goals/weekly-progress')) return json({});
    throw new Error(`unexpected request: ${url}`);
  });
  // Cached by the time we count: fetched now, or still fresh from an earlier test.
  cachedGet('/goals/weekly-progress');
  await new Promise((resolve) => setTimeout(resolve, 20));
  const before = callsTo('/goals/weekly-progress').length;

  render(AssistantPage);
  await vi.waitFor(() => expect(callsTo('/assistant/history')).toHaveLength(1));
  const box = await screen.findByPlaceholderText('Message your coach…');
  await fireEvent.input(box, { target: { value: 'I weighed 181' } });
  await fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('Done.');
  return before;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  // A reader left by an earlier test refetches when the cache is cleared; let it, then forget those calls.
  fetchMock.mockImplementation(async () => json({}));
  invalidateCache('/');
  fetchMock.mockReset();
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Assistant page cache refresh', () => {
  it('requests cached /goals/weekly-progress again after a log_body_weight tool event', async () => {
    const before = await chat([
      { type: 'tool', name: 'log_body_weight', summary: 'Logged 181 lbs' },
      { type: 'delta', text: 'Done.' },
      { type: 'done', conversationId: 'c1' },
    ]);
    await vi.waitFor(() => expect(callsTo('/goals/weekly-progress')).toHaveLength(before + 1));
  });

  it('does not refetch after a reply with no tool event', async () => {
    const before = await chat([
      { type: 'delta', text: 'Done.' },
      { type: 'done', conversationId: 'c1' },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(callsTo('/goals/weekly-progress')).toHaveLength(before);
  });
});
