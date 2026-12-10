// Startup config rules: production refuses to run without a real API key,
// dev binds loopback unless told otherwise, and CORS is an allowlist.
import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import {
  ConfigError,
  CORS_METHODS,
  DEV_WEB_ORIGINS,
  MIN_API_KEY_LENGTH,
  resolveApiKey,
  resolveCorsOrigins,
  resolveHost,
} from './config.js';

const PROD = { NODE_ENV: 'production' };

describe('resolveApiKey', () => {
  it.each([
    ['missing', {}],
    ['empty', { FITLOCAL_API_KEY: '' }],
  ])('throws in production when the key is %s', (_label, extra) => {
    expect(() => resolveApiKey({ ...PROD, ...extra })).toThrow(ConfigError);
    expect(() => resolveApiKey({ ...PROD, ...extra })).toThrow(/FITLOCAL_API_KEY is not set/);
  });

  it('throws in production when the key is shorter than the minimum', () => {
    const short = 'k'.repeat(MIN_API_KEY_LENGTH - 1);
    expect(() => resolveApiKey({ ...PROD, FITLOCAL_API_KEY: short })).toThrow(/too short/);
  });

  it('never puts the key in the error message', () => {
    const short = 'secret-value-under-32-chars';
    try {
      resolveApiKey({ ...PROD, FITLOCAL_API_KEY: short });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as Error).message).not.toContain(short);
    }
  });

  it('returns the key in production when it is long enough', () => {
    const key = 'k'.repeat(MIN_API_KEY_LENGTH);
    expect(resolveApiKey({ ...PROD, FITLOCAL_API_KEY: key })).toBe(key);
  });

  it('returns undefined in dev, even if .env sets a key', () => {
    expect(resolveApiKey({})).toBeUndefined();
    expect(resolveApiKey({ NODE_ENV: 'development', FITLOCAL_API_KEY: 'k'.repeat(64) })).toBeUndefined();
  });
});

describe('resolveHost', () => {
  it('binds loopback in dev by default', () => {
    expect(resolveHost({})).toBe('127.0.0.1');
    expect(resolveHost({ API_HOST: '  ' })).toBe('127.0.0.1');
  });

  it('honours API_HOST in dev (LAN / tailnet opt-in)', () => {
    expect(resolveHost({ API_HOST: '0.0.0.0' })).toBe('0.0.0.0');
    expect(resolveHost({ API_HOST: '100.64.0.1' })).toBe('100.64.0.1');
  });

  it('always binds 0.0.0.0 in production (Fly needs it)', () => {
    expect(resolveHost(PROD)).toBe('0.0.0.0');
    expect(resolveHost({ ...PROD, API_HOST: '127.0.0.1' })).toBe('0.0.0.0');
  });
});

describe('resolveCorsOrigins', () => {
  it('allows no cross-origin access in production by default', () => {
    expect(resolveCorsOrigins(PROD)).toBe(false);
    expect(resolveCorsOrigins({ ...PROD, CORS_ORIGINS: ' , ' })).toBe(false);
  });

  it('allows only the listed origins in production', () => {
    expect(
      resolveCorsOrigins({ ...PROD, CORS_ORIGINS: 'https://a.example, https://b.example/' })
    ).toEqual(['https://a.example', 'https://b.example']);
  });

  it('allows the Vite dev origins in dev, plus any listed', () => {
    expect(resolveCorsOrigins({})).toEqual(DEV_WEB_ORIGINS);
    expect(resolveCorsOrigins({ CORS_ORIGINS: 'https://mac.example.ts.net:5173' })).toEqual([
      ...DEV_WEB_ORIGINS,
      'https://mac.example.ts.net:5173',
    ]);
  });
});

// The resolved value wired into @fastify/cors the way server.ts does it.
describe('CORS headers on responses', () => {
  let app: FastifyInstance;

  async function build(env: Record<string, string>) {
    app = Fastify();
    await app.register(cors, { origin: resolveCorsOrigins(env), methods: CORS_METHODS });
    app.get('/workouts', async () => []);
    await app.ready();
  }

  afterEach(async () => {
    await app?.close();
  });

  const get = (origin: string) =>
    app.inject({ method: 'GET', url: '/workouts', headers: { origin } });
  const preflight = (origin: string) =>
    app.inject({
      method: 'OPTIONS',
      url: '/workouts',
      headers: { origin, 'access-control-request-method': 'DELETE' },
    });

  it('production: no origin gets an allow header, including on preflight', async () => {
    await build(PROD);
    for (const origin of ['https://evil.example', 'http://localhost:5173']) {
      expect((await get(origin)).headers['access-control-allow-origin'], origin).toBeUndefined();
      expect((await preflight(origin)).headers['access-control-allow-origin'], origin).toBeUndefined();
    }
  });

  it('production: a same-origin request (no CORS needed) still succeeds', async () => {
    await build(PROD);
    const res = await app.inject({ method: 'GET', url: '/workouts' });
    expect(res.statusCode).toBe(200);
  });

  it('dev: the Vite origin is allowed, any other origin is not', async () => {
    await build({});
    expect((await get('http://localhost:5173')).headers['access-control-allow-origin']).toBe(
      'http://localhost:5173'
    );
    expect((await preflight('http://localhost:5173')).headers['access-control-allow-origin']).toBe(
      'http://localhost:5173'
    );
    expect((await get('https://evil.example')).headers['access-control-allow-origin']).toBeUndefined();
    expect((await preflight('https://evil.example')).headers['access-control-allow-origin']).toBeUndefined();
  });

  it('dev: an unlisted origin is still served (the Vite proxy forwards phone requests)', async () => {
    await build({});
    expect((await get('https://phone.example.ts.net:5173')).statusCode).toBe(200);
  });

  it('preflight for PUT, PATCH and DELETE advertises those methods (@fastify/cors 11 default is GET, HEAD, POST)', async () => {
    await build({});
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const res = await app.inject({
        method: 'OPTIONS',
        url: '/workouts',
        headers: { origin: 'http://localhost:5173', 'access-control-request-method': method },
      });
      expect(res.headers['access-control-allow-methods']).toContain(method);
    }
  });
});
