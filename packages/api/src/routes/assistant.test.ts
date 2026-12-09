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

// What the mocked model call does next: throw, or reply with this text.
const model = vi.hoisted(() => ({ fail: false, calls: 0 }));

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = {
      stream: () => {
        model.calls++;
        let onText: (delta: string) => void = () => {};
        return {
          on(_event: string, cb: (delta: string) => void) {
            onText = cb;
          },
          async finalMessage() {
            if (model.fail) throw new Error(SDK_ERROR);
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
  model.calls = 0;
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
