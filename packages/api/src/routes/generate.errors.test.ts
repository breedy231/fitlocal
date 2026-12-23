// GET /generate-workout must not forward an unexpected error's text to the
// client. The generate page toasts the response's `error` field, so a TypeError
// or SQLite message would land on the phone, and it would be a 400 (client
// mistake) when it is really a server fault. generate.route.test.ts covers the
// one real client error (unknown day type); this file covers everything else.
//
// generateWorkout is mocked to throw. Schema comes from migrate.ts on a
// throwaway DATABASE_PATH, as in generate.route.test.ts.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-generate-errors-${randomUUID()}.db`);

const mocks = vi.hoisted(() => ({ generateWorkout: vi.fn() }));

vi.mock('../lib/generator.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/generator.js')>();
  return { ...actual, generateWorkout: mocks.generateWorkout };
});

let app: FastifyInstance;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  const { applyErrorHandler } = await import('../lib/http.js');
  const { generateRoutes } = await import('./generate.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(generateRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('GET /generate-workout unexpected failures', () => {
  it('answers an opaque 500 and keeps the internal message out of the body', async () => {
    mocks.generateWorkout.mockImplementation(() => {
      throw new TypeError('secret internal detail');
    });
    const res = await app.inject({ method: 'GET', url: '/generate-workout?dayType=push' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'Internal server error' });
    expect(res.body).not.toContain('secret internal detail');
  });

  it('does the same for a non-Error throw', async () => {
    mocks.generateWorkout.mockImplementation(() => {
      throw 'secret internal detail'; // eslint-disable-line no-throw-literal
    });
    const res = await app.inject({ method: 'GET', url: '/generate-workout?dayType=push' });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('secret internal detail');
  });

  it('still reports an unknown day type as a 400 with its message', async () => {
    mocks.generateWorkout.mockImplementation(() => {
      throw new Error('Unknown day type: arms. Use upper, lower, or fullbody.');
    });
    const res = await app.inject({ method: 'GET', url: '/generate-workout?dayType=arms' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/^Unknown day type/);
  });
});
