// Cache-Control is picked from the matched route pattern, and nothing the API
// returns may be stored by a shared cache.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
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
