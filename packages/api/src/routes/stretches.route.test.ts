// Route tests for GET /stretches (spec 67). No database is touched; the setup
// mirrors the other route tests (Fastify + app.inject).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { stretchRoutes } from './stretches.js';
import { STRETCH_LIBRARY } from '../lib/stretches.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  await app.register(stretchRoutes);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
});

const get = (url: string) => app.inject({ method: 'GET', url });

describe('GET /stretches', () => {
  it('is 400 without muscleGroups', async () => {
    const res = await get('/stretches');
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/muscleGroups/);
  });

  it('is 400 for an empty muscleGroups value', async () => {
    expect((await get('/stretches?muscleGroups=')).statusCode).toBe(400);
  });

  it('returns 1 to 3 unique stretches for chest, all tagged chest', async () => {
    const res = await get('/stretches?muscleGroups=chest');
    expect(res.statusCode).toBe(200);
    const stretches = res.json() as { name: string; muscles: string[] }[];
    expect(stretches.length).toBeGreaterThanOrEqual(1);
    expect(stretches.length).toBeLessThanOrEqual(3);
    for (const s of stretches) expect(s.muscles).toContain('chest');
    expect(new Set(stretches.map(s => s.name)).size).toBe(stretches.length);
  });

  it('tolerates case and surrounding spaces', async () => {
    const res = await get('/stretches?muscleGroups=%20Chest%20,QUADS');
    expect(res.statusCode).toBe(200);
    const stretches = res.json() as { name: string; muscles: string[] }[];
    expect(stretches.length).toBeGreaterThanOrEqual(1);
    expect(stretches.length).toBeLessThanOrEqual(3);
    for (const s of stretches) {
      expect(s.muscles.some(m => m === 'chest' || m === 'quads')).toBe(true);
    }
  });

  it.each([
    ['only a comma', ','],
    ['an unknown muscle', 'pinky'],
  ])('returns [] with 200 for %s', async (_name, value) => {
    const res = await get(`/stretches?muscleGroups=${encodeURIComponent(value)}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('never mutates STRETCH_LIBRARY', async () => {
    const names = STRETCH_LIBRARY.map(s => s.name);
    for (let i = 0; i < 20; i++) {
      await get('/stretches?muscleGroups=chest,back,quads,glutes');
    }
    expect(STRETCH_LIBRARY.length).toBe(names.length);
    expect(STRETCH_LIBRARY.map(s => s.name)).toEqual(names);
  });
});
