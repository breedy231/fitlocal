import { FastifyInstance, FastifyReply } from 'fastify';
import { randomUUID } from 'crypto';
import Anthropic from '@anthropic-ai/sdk';
import { sql } from 'drizzle-orm';
import { ASSISTANT_MAX_MESSAGE_CHARS } from 'fitlocal-shared';
import { db } from '../db.js';
import { assembleContext } from '../lib/assistant/context.js';
import { dropLeadingAssistant } from '../lib/assistant/history.js';
import {
  ASSISTANT_TOOLS,
  MUTATING_TOOLS,
  executeAssistantTool,
  summarizeToolCall,
} from '../lib/assistant/tools.js';

const MODEL = process.env.ASSISTANT_MODEL || 'claude-haiku-4-5';
const MAX_TOOL_ROUNDS = 5;
const HISTORY_LIMIT = 20; // prior messages sent to the model
const SYSTEM_INSTRUCTIONS = `You are the FitLocal assistant — a personal trainer and nutrition coach with full access to the user's gym data, and tools to act on it.

Cardio target: 45–60 min per gym session.
Workout rotation: Push → Pull → Legs.

Use tools to log data or look up history beyond what's shown in the context below. Be concise — the user is often on their phone between sets, and talks in pounds and miles (not kg/meters).

Write in plain text — no Markdown formatting (no **bold**, headers, or bullet syntax), since responses render as plain text. Use short lines and simple dashes for lists.`;

// Longest chat message accepted. Every message is stored and replayed to the
// model as history (up to HISTORY_LIMIT turns), so an unbounded one costs
// tokens on every later turn. A typed or dictated gym question is far shorter.
// Shared with the web chat box, which enforces the same limit as you type.
export const MAX_MESSAGE_CHARS = ASSISTANT_MAX_MESSAGE_CHARS;

// Shown to the client when the model call fails. The SDK's own error text can
// carry request ids, model names and upstream detail; that stays in the log.
export const GENERIC_ASSISTANT_ERROR = 'The assistant ran into a problem. Please try again.';

interface ChatBody {
  message: string;
  conversationId?: string | null;
  clientMessageId?: string | null;
}

const chatBodySchema = {
  type: 'object',
  required: ['message'],
  properties: {
    message: { type: 'string', minLength: 1, maxLength: MAX_MESSAGE_CHARS },
    // The web app sends null until the first reply names a conversation.
    conversationId: { type: ['string', 'null'], maxLength: 64 },
    // Made up by the client, one per message. Sending the same id again (a
    // retry after a dropped connection) never runs the model or tools twice.
    clientMessageId: { type: ['string', 'null'], minLength: 8, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$' },
  },
} as const;

// Persist a message and bump the conversation's updated_at in one transaction so
// "most recent conversation" ordering stays correct (nothing else maintains it).
function saveMessage(
  conversationId: string,
  role: 'user' | 'assistant',
  content: string,
  clientMessageId: string | null = null
) {
  db.run(sql`INSERT INTO assistant_messages (conversation_id, role, content, client_message_id) VALUES (${conversationId}, ${role}, ${content}, ${clientMessageId})`);
  db.run(sql`UPDATE assistant_conversations SET updated_at = datetime('now') WHERE id = ${conversationId}`);
}

// Sent instead of a second answer when the first one is still being written.
export const ALREADY_ANSWERING = 'That message is already being answered. Reload in a moment to see the reply.';

// Client message ids with a model call running right now (this process only).
const inFlight = new Set<string>();

function openStream(reply: FastifyReply) {
  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const send = (event: Record<string, unknown>) => {
    raw.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  return { raw, send };
}

export async function assistantRoutes(app: FastifyInstance) {
  const client = new Anthropic(); // reads ANTHROPIC_API_KEY from env

  // History for the UI on mount: last 50 messages of the most recent conversation.
  app.get('/assistant/history', async () => {
    const conv = db.get<{ id: string }>(
      sql`SELECT id FROM assistant_conversations ORDER BY updated_at DESC LIMIT 1`
    );
    if (!conv) return { conversationId: null, messages: [] };
    const rows = db.all<{ role: string; content: string; created_at: string }>(sql`
      SELECT role, content, created_at FROM assistant_messages
      WHERE conversation_id = ${conv.id} ORDER BY id DESC LIMIT 50
    `);
    return { conversationId: conv.id, messages: rows.reverse() };
  });

  app.post<{ Body: ChatBody }>('/assistant/chat', { schema: { body: chatBodySchema } }, async (req, reply) => {
    const { message } = req.body || {};
    if (!message || typeof message !== 'string' || !message.trim()) {
      return reply.code(400).send({ error: 'message is required' });
    }
    if (!process.env.ANTHROPIC_API_KEY) {
      return reply.code(500).send({ error: 'ANTHROPIC_API_KEY is not configured' });
    }

    // System prompt: stable instructions + per-request context. Cache both —
    // identical across turns within a session (prefix-cached, not re-paid).
    // Built before anything is written: if this throws, the client gets a plain
    // error and no message or empty conversation is left behind.
    const context = assembleContext();
    const system: Anthropic.TextBlockParam[] = [
      { type: 'text', text: SYSTEM_INSTRUCTIONS, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: `User's gym data:\n\n${context}`, cache_control: { type: 'ephemeral' } },
    ];

    // A re-send of a message we already have (the client lost the connection
    // and could not tell whether it arrived). Never run the model or its tools
    // again for it.
    const clientMessageId = req.body.clientMessageId || null;
    const seen = clientMessageId
      ? db.get<{ id: number; conversation_id: string }>(sql`
          SELECT id, conversation_id FROM assistant_messages
          WHERE client_message_id = ${clientMessageId} AND role = 'user'
        `)
      : undefined;
    let resumeConversationId: string | undefined;
    if (seen) {
      // The stored reply is the row right after it, if that row is the assistant's.
      const next = db.get<{ role: string; content: string }>(sql`
        SELECT role, content FROM assistant_messages
        WHERE conversation_id = ${seen.conversation_id} AND id > ${seen.id} ORDER BY id ASC LIMIT 1
      `);
      if (next || inFlight.has(clientMessageId!)) {
        const { raw, send } = openStream(reply);
        if (next?.role === 'assistant') send({ type: 'delta', text: next.content });
        else if (!next) send({ type: 'error', message: ALREADY_ANSWERING });
        // (A later user turn with no reply in between: nothing to replay.)
        send({ type: 'done', conversationId: seen.conversation_id, duplicate: true });
        raw.end();
        return;
      }
      // Stored, but no reply and nothing running: the first attempt died before
      // it answered (model error, restart). Answer it now without storing the
      // message a second time.
      resumeConversationId = seen.conversation_id;
    }

    // Resolve / create conversation.
    let conversationId = resumeConversationId ?? req.body.conversationId ?? undefined;
    if (conversationId) {
      const exists = db.get<{ id: string }>(
        sql`SELECT id FROM assistant_conversations WHERE id = ${conversationId}`
      );
      if (!exists) conversationId = undefined;
    }
    if (!conversationId) {
      conversationId = randomUUID();
      db.run(sql`INSERT INTO assistant_conversations (id) VALUES (${conversationId})`);
    }

    // Persist the user's message. This is the last step before the 200: a
    // client that gets an error status can trust that nothing was stored.
    if (!resumeConversationId) saveMessage(conversationId, 'user', message.trim(), clientMessageId);

    // Load prior history (capped) — exclude the row we just inserted, then re-add it
    // as the final user turn so ordering is explicit.
    // The capped window can open on an assistant turn; the API needs a user turn first.
    const prior = dropLeadingAssistant(db.all<{ role: string; content: string }>(sql`
      SELECT role, content FROM assistant_messages
      WHERE conversation_id = ${conversationId} ORDER BY id DESC LIMIT ${HISTORY_LIMIT}
    `).reverse());
    const messages: Anthropic.MessageParam[] = prior.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    }));

    // SSE setup — take over the socket.
    const { raw, send } = openStream(reply);
    if (clientMessageId) inFlight.add(clientMessageId);

    let assistantText = '';
    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const stream = client.messages.stream({
          model: MODEL,
          max_tokens: 2048,
          system,
          tools: ASSISTANT_TOOLS,
          messages,
        });

        stream.on('text', (delta) => {
          assistantText += delta;
          send({ type: 'delta', text: delta });
        });

        const final = await stream.finalMessage();
        messages.push({ role: 'assistant', content: final.content });

        if (final.stop_reason !== 'tool_use') break;

        // Execute every tool call this round, feed results back.
        const toolResults: Anthropic.ToolResultBlockParam[] = [];
        for (const block of final.content) {
          if (block.type !== 'tool_use') continue;
          const input = (block.input || {}) as Record<string, unknown>;
          const result = executeAssistantTool(block.name, input);
          if (MUTATING_TOOLS.has(block.name)) {
            send({ type: 'tool', name: block.name, summary: summarizeToolCall(block.name, input) });
          }
          toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: result });
        }
        messages.push({ role: 'user', content: toolResults });
      }
    } catch (err) {
      req.log.error({ err }, 'assistant chat failed');
      send({ type: 'error', message: GENERIC_ASSISTANT_ERROR });
    } finally {
      if (clientMessageId) inFlight.delete(clientMessageId);
    }

    // Persist the full assistant reply server-side regardless of client state —
    // on refresh the client reloads it from the DB even if the stream dropped.
    if (assistantText.trim()) saveMessage(conversationId, 'assistant', assistantText.trim());

    send({ type: 'done', conversationId });
    raw.end();
  });
}
