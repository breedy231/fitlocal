// Startup configuration read from the environment. Pure functions so the
// fail-closed rules can be tested without booting server.ts.

type Env = Record<string, string | undefined>;

/** Shortest FITLOCAL_API_KEY production accepts (`openssl rand -hex 32` gives 64). */
export const MIN_API_KEY_LENGTH = 32;

export class ConfigError extends Error {}

export function isProductionEnv(env: Env): boolean {
  return env.NODE_ENV === 'production';
}

// The bearer token every API route requires.
//
// Production fails closed: a missing or short key throws, and server.ts exits
// instead of serving the API with no auth. Dev returns undefined (open): it
// mounts routes without the /api prefix and the dev web app sends no token.
// Dev is protected by binding to loopback instead (see resolveHost).
export function resolveApiKey(env: Env): string | undefined {
  if (!isProductionEnv(env)) return undefined;
  const key = env.FITLOCAL_API_KEY ?? '';
  if (!key) {
    throw new ConfigError(
      'FITLOCAL_API_KEY is not set. Refusing to start in production without API auth.'
    );
  }
  if (key.length < MIN_API_KEY_LENGTH) {
    throw new ConfigError(
      `FITLOCAL_API_KEY is too short (need at least ${MIN_API_KEY_LENGTH} characters). ` +
        'Refusing to start in production. Generate one with: openssl rand -hex 32'
    );
  }
  return key;
}

// Interface the server listens on.
//
// Production always binds 0.0.0.0: Fly's proxy reaches the machine over its
// private network, and every API route there needs the bearer token.
// Dev has no auth, so it binds loopback only. Set API_HOST=0.0.0.0 (or one
// address, e.g. a tailnet IP) to reach the dev API directly from another device.
export function resolveHost(env: Env): string {
  if (isProductionEnv(env)) return '0.0.0.0';
  return env.API_HOST?.trim() || '127.0.0.1';
}

/** Origins the Vite dev server answers on (http, or https with tailnet certs). */
export const DEV_WEB_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'https://localhost:5173',
  'https://127.0.0.1:5173',
];

// Value for @fastify/cors `methods`. @fastify/cors 11 narrowed its default to
// the CORS-safelisted methods (GET, HEAD, POST), which would make browsers
// block cross-origin PUT, PATCH and DELETE (the API uses all three). List them.
export const CORS_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

// Value for @fastify/cors `origin`.
//
// Production serves the web app from the same origin as the API, so no
// cross-origin access is allowed unless CORS_ORIGINS lists origins
// (comma-separated). Dev allows the Vite dev origins plus CORS_ORIGINS.
// `false` turns the CORS headers off entirely.
export function resolveCorsOrigins(env: Env): string[] | false {
  const listed = (env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const origins = isProductionEnv(env) ? listed : [...DEV_WEB_ORIGINS, ...listed];
  return origins.length > 0 ? [...new Set(origins)] : false;
}
