<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { getApiBase, getAuthHeaders } from '$lib/api';
  import { invalidateAfterMutation } from '$lib/api-cache.svelte';
  import { ASSISTANT_MAX_MESSAGE_CHARS } from 'fitlocal-shared';

  interface ToolChip { name: string; summary: string; }
  interface Msg { role: 'user' | 'assistant'; content: string; tools?: ToolChip[]; }

  const DRAFT_KEY = 'fitlocal_assistant_draft';
  // { id, text } of the last message handed to the server. Sending the same
  // text again reuses the id, and the server answers a repeated id from the
  // stored turn instead of running the model (and its tools) twice.
  const SENT_KEY = 'fitlocal_assistant_last_sent';
  const MAX = ASSISTANT_MAX_MESSAGE_CHARS;

  // crypto.randomUUID needs HTTPS; phone testing over plain http has only this.
  function newMessageId(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  function messageIdFor(text: string): string {
    try {
      const last = JSON.parse(localStorage.getItem(SENT_KEY) ?? 'null');
      if (last && last.text === text && typeof last.id === 'string') return last.id;
    } catch { /* unreadable: start a new id */ }
    const id = newMessageId();
    localStorage.setItem(SENT_KEY, JSON.stringify({ id, text }));
    return id;
  }

  let messages = $state<Msg[]>([]);
  let input = $state('');
  let conversationId = $state<string | null>(null);
  let streaming = $state(false);
  // Text of a message that was sent but that the server has not accepted yet.
  // It stays the saved draft until then, so a failed send can't lose it.
  let pendingText = '';
  let sendError = $state('');

  class HttpError extends Error {
    status: number;
    constructor(status: number) {
      super(`HTTP ${status}`);
      this.status = status;
    }
  }
  let loadingHistory = $state(true);
  let scroller: HTMLDivElement | null = null;

  async function scrollToBottom() {
    await tick();
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }

  onMount(async () => {
    input = localStorage.getItem(DRAFT_KEY) ?? '';
    try {
      const res = await fetch(`${getApiBase()}/assistant/history`, { headers: getAuthHeaders() });
      if (res.ok) {
        const data = await res.json();
        conversationId = data.conversationId;
        messages = (data.messages ?? []).map((m: { role: string; content: string }) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content,
        }));
      }
    } catch { /* offline — start fresh */ }
    loadingHistory = false;
    scrollToBottom();
  });

  // iOS PWA swipe-kill does not fire beforeunload — persist the draft on hide.
  function persistDraft() {
    // An unconfirmed message stays in the draft even once new text is typed.
    const draft = pendingText && input.trim() ? `${pendingText}\n${input}` : input.trim() ? input : pendingText;
    if (draft) localStorage.setItem(DRAFT_KEY, draft);
    else localStorage.removeItem(DRAFT_KEY);
  }
  function onVisibility() {
    if (document.visibilityState === 'hidden') persistDraft();
  }
  onMount(() => {
    document.addEventListener('visibilitychange', onVisibility);
  });
  onDestroy(() => {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
  });

  function newConversation() {
    if (streaming) return;
    messages = [];
    conversationId = null;
    input = '';
    sendError = '';
    localStorage.removeItem(DRAFT_KEY);
    localStorage.removeItem(SENT_KEY);
  }

  async function send() {
    const text = input.trim();
    if (!text || streaming) return;
    // A restored draft can be over the limit (maxlength only stops typing).
    if (text.length > MAX) {
      sendError = `Too long: ${text.length} of ${MAX} characters. Shorten it and send again.`;
      return;
    }
    sendError = '';
    const clientMessageId = messageIdFor(text);
    // Clear the box now, but keep the text as the saved draft until the server
    // accepts it (see pendingText).
    input = '';
    pendingText = text;
    persistDraft();
    messages = [...messages, { role: 'user', content: text }];
    const assistantIdx = messages.length;
    messages = [...messages, { role: 'assistant', content: '', tools: [] }];
    streaming = true;
    scrollToBottom();

    try {
      const res = await fetch(`${getApiBase()}/assistant/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ message: text, conversationId, clientMessageId }),
      });
      if (!res.ok || !res.body) throw new HttpError(res.status);
      // Accepted: the server stores the message as its last step before the 200.
      pendingText = '';
      persistDraft();

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const chunks = buf.split('\n\n');
        buf = chunks.pop() ?? ''; // keep incomplete trailing chunk
        for (const chunk of chunks) {
          const line = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          const evt = JSON.parse(line.slice(6));
          const cur = messages[assistantIdx];
          if (evt.type === 'delta') {
            cur.content += evt.text;
            messages = messages;
          } else if (evt.type === 'tool') {
            cur.tools = [...(cur.tools ?? []), { name: evt.name, summary: evt.summary }];
            messages = messages;
            // The server sends this after the tool ran, and the page's fetch
            // bypasses api(), so clear the health caches here (home cut card).
            // The event can't say the tool failed; a needless refresh is harmless.
            if (evt.name === 'log_body_weight') invalidateAfterMutation('/health/sync');
          } else if (evt.type === 'done') {
            conversationId = evt.conversationId;
            // Turn finished: the same words sent later are a new message.
            localStorage.removeItem(SENT_KEY);
          } else if (evt.type === 'error') {
            cur.content += `\n\n⚠️ ${evt.message}`;
            messages = messages;
          }
          scrollToBottom();
        }
      }
    } catch (err) {
      if (pendingText) {
        // No 200 came back. Take the bubbles back out and put the text back in
        // the box (ahead of anything typed since).
        messages = messages.slice(0, assistantIdx - 1);
        const typedSince = input.trim();
        input = typedSince ? `${pendingText}\n${input}` : pendingText;
        pendingText = '';
        persistDraft();
        if (err instanceof HttpError) {
          // The server answered with an error, and it stores nothing in that case.
          sendError = `Not sent (HTTP ${err.status}). Your message is back in the box.`;
        } else {
          // The connection dropped: it may or may not have arrived. Unchanged
          // text is re-sent under the same id, so the server won't act twice.
          sendError = typedSince
            ? 'Connection lost, so this may not have been sent. Your message is back in the box, ahead of what you typed since.'
            : 'Connection lost, so this may not have been sent. Your message is back in the box. Sending it again is safe: it will not be logged twice.';
        }
      } else {
        messages[assistantIdx].content += `\n\n⚠️ ${err instanceof Error ? err.message : 'Connection lost'}`;
        messages = messages;
      }
    } finally {
      streaming = false;
      scrollToBottom();
    }
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }
</script>

<div class="flex flex-col h-screen" style="background-color: #0f0f0f;">
  <!-- Header -->
  <header class="flex items-center justify-between pl-4 pr-14 md:pr-4 py-3 border-b border-neutral-800 shrink-0">
    <h1 class="text-lg font-bold text-green-400">Coach</h1>
    <button
      onclick={newConversation}
      disabled={streaming}
      class="text-sm text-neutral-400 hover:text-neutral-200 disabled:opacity-40 min-h-[44px] px-3 rounded-lg hover:bg-neutral-800 transition-colors"
    >
      New chat
    </button>
  </header>

  <!-- Messages -->
  <div bind:this={scroller} class="flex-1 overflow-y-auto px-4 py-4 space-y-4 md:pb-4 pb-[calc(80px+env(safe-area-inset-bottom))]">
    {#if loadingHistory}
      <p class="text-neutral-600 text-sm text-center mt-8">Loading…</p>
    {:else if messages.length === 0}
      <div class="text-neutral-500 text-sm text-center mt-12 space-y-2">
        <p>Ask about your training, log your weight, or look up a lift.</p>
        <p class="text-neutral-600">"What's my next workout?" · "I weighed 181" · "What did I bench last month?"</p>
      </div>
    {/if}

    {#each messages as msg}
      <div class="flex {msg.role === 'user' ? 'justify-end' : 'justify-start'}">
        <div
          class="max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap break-words {msg.role === 'user'
            ? 'bg-green-600 text-white'
            : 'bg-neutral-800 text-neutral-100'}"
        >
          {#if msg.tools && msg.tools.length > 0}
            <div class="flex flex-wrap gap-1.5 mb-2">
              {#each msg.tools as tool}
                <span class="inline-flex items-center gap-1 text-xs bg-green-500/15 text-green-300 rounded-full px-2 py-0.5">
                  ✓ {tool.summary}
                </span>
              {/each}
            </div>
          {/if}
          {#if msg.content}
            {msg.content}
          {:else if streaming}
            <span class="text-neutral-500">…</span>
          {/if}
        </div>
      </div>
    {/each}
  </div>

  <!-- Input pinned above the safe area -->
  <div
    class="border-t border-neutral-800 px-3 py-2 shrink-0"
    style="background-color: #1a1a1a; padding-bottom: calc(0.5rem + env(safe-area-inset-bottom));"
  >
    {#if sendError}
      <p class="px-1 pb-2 text-xs text-amber-400" role="alert">{sendError}</p>
    {/if}
    <div class="flex items-end gap-2">
      <textarea
        bind:value={input}
        onkeydown={onKeydown}
        maxlength={MAX}
        rows="1"
        placeholder="Message your coach…"
        class="flex-1 resize-none rounded-2xl bg-neutral-900 text-neutral-100 placeholder-neutral-600 px-4 py-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-green-500 max-h-32"
      ></textarea>
      <button
        onclick={send}
        disabled={streaming || !input.trim()}
        class="shrink-0 min-h-[44px] min-w-[44px] rounded-full bg-green-600 text-white flex items-center justify-center disabled:opacity-40 transition-opacity"
        aria-label="Send"
      >
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 19V5m0 0l-7 7m7-7l7 7" />
        </svg>
      </button>
    </div>
  </div>
</div>
