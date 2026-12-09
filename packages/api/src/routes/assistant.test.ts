// POST /assistant/chat: the message is length-capped, and a failed model call
// never sends the SDK's error text to the client. The Anthropic SDK is mocked,
// so nothing leaves the machine. Schema comes from migrate.ts on a temp DB.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-assistant-${randomUUID()}.db`);
const SDK_ERROR =
  '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"req_test123"}';

// What the mocked model call does next: throw, ask for the weight-logging
// tool first, or just reply. `gate` holds the reply back until released.
const model = vi.hoisted(() => ({
  fail: false,
  useTool: false,
  calls: 0,
  toolRuns: [] as string[],
  gate: null as Promise<void> | null,
}));

// Real tools, with a counter on the executor.
vi.mock('../lib/assistant/tools.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/assistant/tools.js')>();
  return {
    ...real,
    executeAssistantTool: (name: string, input: Record<string, unknown>) => {
      model.toolRuns.push(name);
      return real.executeAssistantTool(name, input);
    },
  };
});

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = {
      stream: (params: { messages: Array<{ role: string; content: unknown }> }) => {
        model.calls++;
        // Second round of a tool turn: the last message carries the tool result.
        const afterTool = Array.isArray(params.messages.at(-1)?.content);
        let onText: (delta: string) => void = () => {};
        return {
          on(_event: string, cb: (delta: string) => void) {
            onText = cb;
          },
          async finalMessage() {
            if (model.fail) throw new Error(SDK_ERROR);
            if (model.gate) await model.gate;
            if (model.useTool && !afterTool) {
              return {
                content: [{ type: 'tool_use', id: 'toolu_test', name: 'log_body_weight', input: { lbs: 123.4 } }],
                stop_reason: 'tool_use',
              };
            }
            onText('Hello');
            return { content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn' };
          },
        };
      },
    };
  },
}));

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
let MAX_MESSAGE_CHARS: number;
let GENERIC_ASSISTANT_ERROR: string;
const ORIGINAL_KEY = process.env.ANTHROPIC_API_KEY;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  const { applyErrorHandler } = await import('../lib/http.js');
  const mod = await import('./assistant.js');
  ({ MAX_MESSAGE_CHARS, GENERIC_ASSISTANT_ERROR } = mod);
  app = Fastify();
  applyErrorHandler(app);
  await app.register(mod.assistantRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  if (ORIGINAL_KEY === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = ORIGINAL_KEY;
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

beforeEach(() => {
  model.fail = false;
  model.useTool = false;
  model.calls = 0;
  model.toolRuns = [];
  model.gate = null;
});

const chat = (payload: unknown) =>
  app.inject({ method: 'POST', url: '/assistant/chat', payload: payload as object });

const events = (body: string): Array<Record<string, unknown>> =>
  body
    .split('\n\n')
    .filter((chunk) => chunk.startsWith('data: '))
    .map((chunk) => JSON.parse(chunk.slice(6)));

const storedMessages = () =>
  (sqlite.prepare('SELECT COUNT(*) AS n FROM assistant_messages').get() as { n: number }).n;

describe('POST /assistant/chat message validation', () => {
  it('rejects a message over the length cap before storing or calling the model', async () => {
    const before = storedMessages();
    const res = await chat({ message: 'a'.repeat(MAX_MESSAGE_CHARS + 1) });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Validation failed');
    expect(storedMessages()).toBe(before);
    expect(model.calls).toBe(0);
  });

  it.each([[{}], [{ message: '' }], [{ message: '   ' }]])('rejects %j', async (payload) => {
    const res = await chat(payload);
    expect(res.statusCode).toBe(400);
    expect(model.calls).toBe(0);
  });

  it('accepts a message exactly at the cap, with the null conversationId the web app sends', async () => {
    const res = await chat({ message: 'a'.repeat(MAX_MESSAGE_CHARS), conversationId: null });
    expect(res.statusCode).toBe(200);
    const evts = events(res.body);
    expect(evts).toContainEqual({ type: 'delta', text: 'Hello' });
    expect(evts.at(-1)).toMatchObject({ type: 'done' });
  });
});

describe('POST /assistant/chat when the model call fails', () => {
  it('sends a generic error and keeps the SDK detail out of the response', async () => {
    model.fail = true;
    const res = await chat({ message: 'what should I lift today?' });
    expect(res.statusCode).toBe(200); // SSE stream already open
    expect(events(res.body)).toContainEqual({ type: 'error', message: GENERIC_ASSISTANT_ERROR });
    expect(res.body).not.toContain('authentication_error');
    expect(res.body).not.toContain('x-api-key');
    expect(res.body).not.toContain('req_test123');
    expect(events(res.body).at(-1)).toMatchObject({ type: 'done' });
  });
});

// A re-send after a dropped connection carries the same clientMessageId.
describe('POST /assistant/chat with a repeated clientMessageId', () => {
  const rowsFor = (id: string) =>
    (sqlite.prepare('SELECT COUNT(*) AS n FROM assistant_messages WHERE client_message_id = ?').get(id) as { n: number }).n;

  it('answers the re-send from the stored turn: no second model call, no second tool run', async () => {
    model.useTool = true;
    const id = randomUUID();
    const first = await chat({ message: 'I weighed 123.4 this morning', clientMessageId: id });
    expect(first.statusCode).toBe(200);
    expect(events(first.body)).toContainEqual({ type: 'tool', name: 'log_body_weight', summary: 'logged 123.4 lbs' });
    expect(model.toolRuns).toEqual(['log_body_weight']);
    expect(model.calls).toBe(2); // tool round + reply round
    const conversationId = events(first.body).at(-1)?.conversationId;
    const total = storedMessages();

    // The client never saw the reply, so it re-sends without a conversation id.
    const again = await chat({ message: 'I weighed 123.4 this morning', clientMessageId: id, conversationId: null });
    expect(again.statusCode).toBe(200);
    expect(events(again.body)).toEqual([
      { type: 'delta', text: 'Hello' },
      { type: 'done', conversationId, duplicate: true },
    ]);
    expect(model.toolRuns).toEqual(['log_body_weight']);
    expect(model.calls).toBe(2);
    expect(storedMessages()).toBe(total);
    expect(rowsFor(id)).toBe(1);
  });

  it('does not start a second answer while the first is still being written', async () => {
    let release = () => {};
    model.gate = new Promise<void>((resolve) => { release = resolve; });
    model.useTool = true;
    const id = randomUUID();
    const first = chat({ message: 'log 123.4', clientMessageId: id });
    await vi.waitFor(() => expect(model.calls).toBe(1));

    const again = await chat({ message: 'log 123.4', clientMessageId: id });
    expect(events(again.body).map((e) => e.type)).toEqual(['error', 'done']);
    expect(model.calls).toBe(1);

    release();
    expect(events((await first).body).at(-1)).toMatchObject({ type: 'done' });
    expect(model.toolRuns).toEqual(['log_body_weight']);
    expect(rowsFor(id)).toBe(1);
  });

  it('answers a stored message whose first attempt failed, without storing it twice', async () => {
    model.fail = true;
    const id = randomUUID();
    await chat({ message: 'what next?', clientMessageId: id });
    expect(rowsFor(id)).toBe(1);

    model.fail = false;
    const again = await chat({ message: 'what next?', clientMessageId: id });
    expect(events(again.body)).toContainEqual({ type: 'delta', text: 'Hello' });
    expect(rowsFor(id)).toBe(1);
  });

  it('treats different ids, and messages with no id, as separate messages', async () => {
    const before = storedMessages();
    await chat({ message: 'same words', clientMessageId: randomUUID() });
    await chat({ message: 'same words', clientMessageId: randomUUID() });
    await chat({ message: 'same words' });
    await chat({ message: 'same words' });
    expect(model.calls).toBe(4);
    expect(storedMessages()).toBe(before + 8);
  });

  it('rejects a malformed id', async () => {
    const res = await chat({ message: 'hi', clientMessageId: 'no spaces allowed' });
    expect(res.statusCode).toBe(400);
    expect(model.calls).toBe(0);
  });
});

describe('POST /assistant/chat stores nothing unless it answers 200', () => {
  it('leaves no message or conversation behind when the server is not configured', async () => {
    const key = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const before = storedMessages();
      const convs = () =>
        (sqlite.prepare('SELECT COUNT(*) AS n FROM assistant_conversations').get() as { n: number }).n;
      const convsBefore = convs();
      const res = await chat({ message: 'hello', clientMessageId: randomUUID() });
      expect(res.statusCode).toBe(500);
      expect(storedMessages()).toBe(before);
      expect(convs()).toBe(convsBefore);
    } finally {
      process.env.ANTHROPIC_API_KEY = key;
    }
  });
});
