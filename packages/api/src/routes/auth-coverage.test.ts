// Auth on the REAL routes. lib/auth.test.ts proves registerApi's hook with stub
// routes; this file mounts every route module in routes/ the way production
// does (prefix /api, a key set) and checks that each registered route refuses a
// request without the token, before its handler can read or write anything.
//
// It also guards the wiring in server.ts, which can't be imported in a test
// (it listens on a port): a new routes/*.ts file must be listed in
// registerApi's `routes` array, never registered on `app` directly.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH. The key is made up.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import Fastify, { type FastifyInstance } from 'fastify';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP_DB = path.join(os.tmpdir(), `fitlocal-auth-coverage-${randomUUID()}.db`);
const KEY = 'test-key-not-a-real-secret';

type RoutePlugin = (app: FastifyInstance) => Promise<void>;

const routeFiles = fs
  .readdirSync(HERE)
  .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .sort();

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
// name of the exported plugin -> file it came from
const pluginNames = new Map<string, string>();
const registered: { method: string; url: string }[] = [];
let workoutId: number;

// A concrete URL for a route pattern: every `:param` becomes 1.
const concrete = (url: string) => url.replace(/:[A-Za-z]+/g, '1');

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  workoutId = Number(sqlite.prepare("INSERT INTO workouts (date) VALUES ('2026-01-05')").run().lastInsertRowid);

  const plugins: RoutePlugin[] = [];
  for (const file of routeFiles) {
    const mod = (await import(pathToFileURL(path.join(HERE, file)).href)) as Record<string, unknown>;
    for (const [name, value] of Object.entries(mod)) {
      if (typeof value === 'function' && /Routes$/.test(name)) {
        plugins.push(value as RoutePlugin);
        pluginNames.set(name, file);
      }
    }
  }

  const { registerApi } = await import('../lib/auth.js');
  const { applyErrorHandler } = await import('../lib/http.js');
  app = Fastify();
  applyErrorHandler(app);
  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) registered.push({ method, url: route.url });
  });
  await registerApi(app, {
    prefix: '/api',
    apiKey: KEY,
    health: async () => ({ status: 'ok' }),
    routes: plugins,
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('every real API route requires the token', () => {
  it('finds the route modules (a guard against this test checking nothing)', () => {
    expect(pluginNames.size).toBe(routeFiles.length);
    const protectedRoutes = registered.filter(r => r.url !== '/api/health');
    expect(protectedRoutes.length).toBeGreaterThan(80);
    // The write paths this app can least afford to leave open.
    for (const [method, url] of [
      ['POST', '/api/workouts'],
      ['POST', '/api/workouts/start'],
      ['DELETE', '/api/workouts/bulk'],
      ['PATCH', '/api/sets/:id'],
      ['POST', '/api/health/sync'],
      ['POST', '/api/health/import-apple'],
      ['POST', '/api/workout-sessions'],
      ['POST', '/api/hr-samples'],
      ['PUT', '/api/goals'],
      ['POST', '/api/assistant/chat'],
    ]) {
      expect(registered, `${method} ${url}`).toContainEqual({ method, url });
    }
  });

  it('answers 401 on every route and method without a token', async () => {
    const open: string[] = [];
    for (const { method, url } of registered) {
      if (url === '/api/health') continue;
      const res = await app.inject({ method: method as 'GET', url: concrete(url) });
      if (res.statusCode !== 401) open.push(`${method} ${url} -> ${res.statusCode}`);
    }
    expect(open).toEqual([]);
  });

  it('answers 401 with a wrong token too', async () => {
    const open: string[] = [];
    for (const { method, url } of registered) {
      if (url === '/api/health') continue;
      const res = await app.inject({
        method: method as 'GET',
        url: concrete(url),
        headers: { authorization: 'Bearer wrong-key-not-a-real-one' },
      });
      if (res.statusCode !== 401) open.push(`${method} ${url} -> ${res.statusCode}`);
    }
    expect(open).toEqual([]);
  });

  it('an unauthenticated write never reaches its handler', async () => {
    const del = await app.inject({ method: 'DELETE', url: `/api/workouts/${workoutId}` });
    expect(del.statusCode).toBe(401);
    const bulk = await app.inject({ method: 'DELETE', url: '/api/workouts/bulk', payload: { ids: [workoutId] } });
    expect(bulk.statusCode).toBe(401);
    const create = await app.inject({ method: 'POST', url: '/api/workouts', payload: { date: '2026-01-06' } });
    expect(create.statusCode).toBe(401);
    const sync = await app.inject({ method: 'POST', url: '/api/health/sync', payload: { steps: 100 } });
    expect(sync.statusCode).toBe(401);

    expect(sqlite.prepare('SELECT id FROM workouts').all()).toEqual([{ id: workoutId }]);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM health_snapshots').get()).toEqual({ n: 0 });
  });

  it('a percent-encoded path gets no further than a plain one', async () => {
    for (const url of ['/%61pi/workouts', '/api/%77orkouts', `/api/workouts/%3${workoutId}`]) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(401);
    }
  });

  it('the same routes work with the token (the 401s above are the auth hook, not broken routes)', async () => {
    const headers = { authorization: `Bearer ${KEY}` };
    const list = await app.inject({ method: 'GET', url: '/api/workouts', headers });
    expect(list.statusCode).toBe(200);
    expect(list.json().map((w: { id: number }) => w.id)).toEqual([workoutId]);
    const one = await app.inject({ method: 'GET', url: `/api/workouts/${workoutId}`, headers });
    expect(one.statusCode).toBe(200);
  });

  it('only /api/health is public', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
  });
});

describe('server.ts wiring', () => {
  const serverSrc = fs.readFileSync(path.join(HERE, '..', 'server.ts'), 'utf8');
  const routesArray = serverSrc.match(/registerApi\(app,\s*\{[\s\S]*?routes:\s*\[([\s\S]*?)\]/)?.[1] ?? '';

  it('passes every route module to registerApi', () => {
    const listed = new Set(routesArray.split(',').map(s => s.trim()).filter(Boolean));
    const missing = [...pluginNames].filter(([name]) => !listed.has(name)).map(([name, file]) => `${name} (${file})`);
    expect(missing).toEqual([]);
    // ...and lists nothing that is not a route module.
    expect([...listed].filter(name => !pluginNames.has(name))).toEqual([]);
  });

  it('registers no route on the root app, outside the authenticated scope', () => {
    const direct = serverSrc.match(/\bapp\.(get|post|put|patch|delete|route|all)\s*[(<]/g) ?? [];
    expect(direct).toEqual([]);
    // A plugin registered straight on `app` would skip the hook as well.
    const registeredOnApp = [...serverSrc.matchAll(/app\.register\((\w+)/g)].map(m => m[1]);
    expect(registeredOnApp.filter(name => pluginNames.has(name))).toEqual([]);
  });
});
