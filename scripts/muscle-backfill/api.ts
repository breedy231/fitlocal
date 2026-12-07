/**
 * Tiny API client for the muscle backfill tools. Target and key are resolved the
 * same way scripts/check-active-workout.sh does: FITLOCAL_API_BASE (default:
 * production) and FITLOCAL_API_KEY from the environment, else from the repo's .env.
 * The key is never printed.
 */

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { ApiExercise } from './lib.js';

// Node tries IPv6 and IPv4 in turn and gives each attempt only 250 ms by default;
// one slow connect then fails the whole request with ETIMEDOUT. Give it room.
net.setDefaultAutoSelectFamilyAttemptTimeout(10_000);

const NETWORK_RETRIES = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const PROD_BASE = 'https://fitlocal-app.fly.dev/api';

export interface Api {
  base: string;
  key: string | null;
}

function keyFromEnvFile(repoRoot: string): string | null {
  const envFile = path.join(repoRoot, '.env');
  if (!fs.existsSync(envFile)) return null;
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?FITLOCAL_API_KEY\s*=\s*(.*)\s*$/.exec(line);
    if (m) return m[1].replace(/^(['"])(.*)\1$/, '$2') || null;
  }
  return null;
}

export function resolveApi(repoRoot: string): Api {
  const base = (process.env.FITLOCAL_API_BASE || PROD_BASE).replace(/\/+$/, '');
  const key = process.env.FITLOCAL_API_KEY || keyFromEnvFile(repoRoot);
  return { base, key };
}

export interface ApiResponse {
  status: number;
  ok: boolean;
  body: unknown;
}

export async function request(api: Api, method: 'GET' | 'PUT', route: string, body?: unknown): Promise<ApiResponse> {
  const headers: Record<string, string> = {};
  if (api.key) headers.Authorization = `Bearer ${api.key}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  // A request that never connected was not received, and both verbs used here
  // (GET, and PUT of a full value) are safe to repeat, so retry network errors.
  // An HTTP error status is NOT retried: the caller decides what to do with it.
  let res: Response | undefined;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await fetch(`${api.base}${route}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        signal: AbortSignal.timeout(30_000),
      });
      break;
    } catch (err) {
      if (attempt >= NETWORK_RETRIES) {
        const cause = (err as { cause?: { code?: string } })?.cause?.code;
        throw new Error(`${method} ${api.base}${route} failed after ${attempt} attempts${cause ? ` (${cause})` : ''}`);
      }
      await sleep(1000 * attempt);
    }
  }
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // keep the raw text (an HTML error page, an empty body)
  }
  return { status: res.status, ok: res.ok, body: parsed };
}

/** GET /exercises, raw (the full rows, so a saved copy can restore anything). */
export async function fetchExercisesRaw(api: Api): Promise<Record<string, unknown>[]> {
  const res = await request(api, 'GET', '/exercises');
  if (!res.ok) throw new Error(`GET ${api.base}/exercises returned ${res.status}`);
  if (!Array.isArray(res.body)) throw new Error(`GET ${api.base}/exercises did not return a list`);
  return res.body as Record<string, unknown>[];
}

export function toApiExercises(rows: unknown): ApiExercise[] {
  if (!Array.isArray(rows)) throw new Error('expected a list of exercises');
  return rows.map((r, i) => {
    const row = r as Partial<ApiExercise>;
    if (typeof row?.id !== 'number' || typeof row?.name !== 'string') {
      throw new Error(`exercise #${i} has no numeric id / string name`);
    }
    return {
      id: row.id,
      name: row.name,
      primaryMuscles: Array.isArray(row.primaryMuscles) ? row.primaryMuscles : null,
      secondaryMuscles: Array.isArray(row.secondaryMuscles) ? row.secondaryMuscles : null,
    };
  });
}

export async function fetchExercises(api: Api): Promise<ApiExercise[]> {
  return toApiExercises(await fetchExercisesRaw(api));
}
