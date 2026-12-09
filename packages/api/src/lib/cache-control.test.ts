// Cache-Control is picked from the matched route pattern, and nothing the API
// returns may be stored by a shared cache.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { registerApi } from './auth.js';
import { cacheControlFor, registerCacheHeaders } from './cache-control.js';

async function routes(app: FastifyInstance) {
  app.get('/exercises', async () => []);
  app.get('/exercises/search', async () => []);
  app.get('/exercises/:id', async () => ({}));
  app.get('/stretches', async () => []);
  app.get('/workouts', async () => []);
  app.post('/workouts', async () => ({}));
  app.get('/generate-workout', async () => ({}));
  app.get('/settings', async () => ({}));
}

async function buildApp(prefix: string) {
  const app = Fastify();
  await registerApi(app, {
    prefix,
    allowOpen: true,
    health: async () => ({ status: 'ok' }),
    routes: [routes],
  });
  registerCacheHeaders(app, prefix);
  // Stands in for the static SPA: a non-API path that looks like an API one.
  app.get('/workouts/page', async () => 'html');
  await app.ready();
  return app;
}

describe('cacheControlFor', () => {
  it('never returns a public policy', () => {
    for (const url of [
      '/exercises',
      '/exercises/:id',
      '/exercises/:id/progression',
      '/stretches',
      '/reports/volume',
      '/recovery-summary',
      '/programs/active',
      '/challenges',
      '/workouts/:id',
      '/goals',
      '/routines',
    ]) {
      const header = cacheControlFor(url);
      expect(header, url).toMatch(/^private, /);
      expect(header, url).not.toMatch(/public/);
    }
  });

  it('leaves search, generation and unlisted routes uncached', () => {
    expect(cacheControlFor('/exercises/search')).toBeUndefined();
    expect(cacheControlFor('/generate-workout')).toBe('no-cache');
    expect(cacheControlFor('/settings')).toBeUndefined();
    expect(cacheControlFor('/health')).toBeUndefined();
  });
});

describe('cache headers under the /api prefix (production wiring)', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp('/api');
  });
  afterAll(async () => {
    await app?.close();
  });

  const cc = async (url: string, method: 'GET' | 'POST' = 'GET') =>
    (await app.inject({ method, url })).headers['cache-control'];

  it('marks the exercise catalog and stretches private', async () => {
    expect(await cc('/api/exercises')).toBe('private, max-age=3600, stale-while-revalidate=86400');
    expect(await cc('/api/exercises/12')).toBe('private, max-age=3600, stale-while-revalidate=86400');
    expect(await cc('/api/stretches')).toBe('private, max-age=3600');
  });

  it('applies the same policy however the URL is spelled', async () => {
    // The old hook read the raw URL, so these got no header at all.
    expect(await cc('/%61pi/workouts')).toBe(await cc('/api/workouts'));
    expect(await cc('/api/%77orkouts')).toBe('private, max-age=10, stale-while-revalidate=60');
  });

  it('is not fooled by "search" in the query string or an id', async () => {
    // Raw-URL matching dropped the header for these; the pattern is /exercises.
    expect(await cc('/api/exercises?q=search')).toBe('private, max-age=3600, stale-while-revalidate=86400');
    expect(await cc('/api/exercises/search')).toBeUndefined();
  });

  it('sets nothing for non-GET requests, unlisted routes and 404s', async () => {
    expect(await cc('/api/workouts', 'POST')).toBeUndefined();
    expect(await cc('/api/settings')).toBeUndefined();
    expect(await cc('/api/health')).toBeUndefined();
    expect(await cc('/api/nope')).toBeUndefined();
  });

  it('leaves non-API paths alone even when they look like API routes', async () => {
    expect(await cc('/workouts/page')).toBeUndefined();
  });

  it('keeps generation responses uncached', async () => {
    expect(await cc('/api/generate-workout')).toBe('no-cache');
  });
});

describe('cache headers with no prefix (dev wiring)', () => {
  it('matches unprefixed routes', async () => {
    const app = await buildApp('');
    try {
      const res = await app.inject({ method: 'GET', url: '/exercises' });
      expect(res.headers['cache-control']).toBe('private, max-age=3600, stale-while-revalidate=86400');
    } finally {
      await app.close();
    }
  });
});

// The production wiring from server.ts: API under /api, then the built web app
// from @fastify/static, then the SPA fallback as the not-found handler. Web app
// pages share names with API routes (/workouts, /exercises, /routines), so the
// hook must not hand them an API cache policy.
describe('static files and the SPA fallback (production wiring)', () => {
  const STATIC_ROOT = path.join(os.tmpdir(), `fitlocal-cache-${randomUUID()}`);
  const SHELL = '<!doctype html><title>FitLocal</title>';
  let app: FastifyInstance;
  let bare: FastifyInstance; // same wiring without the cache hook, as the baseline

  async function build(withCacheHook: boolean) {
    const instance = Fastify();
    await registerApi(instance, {
      prefix: '/api',
      apiKey: 'k'.repeat(40),
      health: async () => ({ status: 'ok' }),
      routes: [routes],
    });
    if (withCacheHook) registerCacheHeaders(instance, '/api');
    await instance.register(fastifyStatic, { root: STATIC_ROOT });
    instance.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
    await instance.ready();
    return instance;
  }

  beforeAll(async () => {
    fs.mkdirSync(path.join(STATIC_ROOT, 'workouts'), { recursive: true });
    fs.mkdirSync(path.join(STATIC_ROOT, '_app'), { recursive: true });
    fs.writeFileSync(path.join(STATIC_ROOT, 'index.html'), SHELL);
    fs.writeFileSync(path.join(STATIC_ROOT, 'workouts', 'data.json'), '{"static":true}');
    fs.writeFileSync(path.join(STATIC_ROOT, 'exercises.html'), '<p>static</p>');
    fs.writeFileSync(path.join(STATIC_ROOT, '_app', 'app.js'), 'console.log(1)');
    app = await build(true);
    bare = await build(false);
  });

  afterAll(async () => {
    await app?.close();
    await bare?.close();
    fs.rmSync(STATIC_ROOT, { recursive: true, force: true });
  });

  it.each([
    ['a static file under an API-like folder', '/workouts/data.json', '{"static":true}'],
    ['a static file with an API-like name', '/exercises.html', '<p>static</p>'],
    ['an ordinary asset', '/_app/app.js', 'console.log(1)'],
    ['the SPA fallback for /workouts', '/workouts', SHELL],
    ['the SPA fallback for /exercises/12', '/exercises/12', SHELL],
    ['the SPA fallback for /routines', '/routines', SHELL],
    ['the SPA fallback for /generate-workout', '/generate-workout', SHELL],
  ])('leaves %s alone', async (_label, url, body) => {
    const res = await app.inject({ method: 'GET', url });
    const baseline = await bare.inject({ method: 'GET', url });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(body);
    // Exactly what @fastify/static sets on its own; no API policy on top.
    expect(res.headers['cache-control']).toBe(baseline.headers['cache-control']);
    expect(String(res.headers['cache-control'])).not.toMatch(/private|no-cache|stale-while-revalidate/);
  });

  it('still applies the API policy to the real API route of the same name', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/workouts',
      headers: { authorization: `Bearer ${'k'.repeat(40)}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, max-age=10, stale-while-revalidate=60');
  });

  it('sets no cache policy on an API 404 or a 401', async () => {
    const missing = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['cache-control']).toBeUndefined();
    const denied = await app.inject({ method: 'GET', url: '/api/workouts' });
    expect(denied.statusCode).toBe(401);
    expect(denied.headers['cache-control']).toBeUndefined();
  });
});
