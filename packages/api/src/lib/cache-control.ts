import type { FastifyInstance } from 'fastify';

// Cache-Control for GET responses, chosen from the *matched route pattern*
// (`req.routeOptions.url`, e.g. `/api/exercises/:id`), never the raw `req.url`:
// the router percent-decodes the path before matching, so a check on the raw
// URL can be skipped or fooled by how the URL is spelled.
//
// Everything is `private`. Every API response sits behind the bearer token and
// is one person's data (the exercise catalog carries their own edits), so no
// shared cache (proxy, CDN) may store it.

/** `routeUrl` is the route pattern with the API prefix already removed. */
export function cacheControlFor(routeUrl: string): string | undefined {
  if (routeUrl.startsWith('/exercises') && !routeUrl.includes('search')) {
    return 'private, max-age=3600, stale-while-revalidate=86400';
  }
  if (routeUrl.startsWith('/stretches')) return 'private, max-age=3600';
  if (routeUrl.startsWith('/reports/')) return 'private, max-age=60, stale-while-revalidate=300';
  if (routeUrl.startsWith('/recovery-summary')) return 'private, max-age=30, stale-while-revalidate=120';
  if (routeUrl.startsWith('/programs/active')) return 'private, max-age=30, stale-while-revalidate=120';
  if (routeUrl.startsWith('/challenges')) return 'private, max-age=60, stale-while-revalidate=300';
  if (routeUrl.startsWith('/workouts')) return 'private, max-age=10, stale-while-revalidate=60';
  if (routeUrl.startsWith('/goals')) return 'private, max-age=60, stale-while-revalidate=300';
  if (routeUrl.startsWith('/routines')) return 'private, max-age=60, stale-while-revalidate=300';
  if (routeUrl.startsWith('/generate-workout')) return 'no-cache';
  return undefined;
}

/** `prefix` is the API mount point: '/api' in production, '' in dev. */
export function registerCacheHeaders(app: FastifyInstance, prefix: string) {
  app.addHook('onSend', (req, reply, _payload, done) => {
    // Unmatched requests (404) have no route pattern; static files match `/*`.
    const pattern = req.routeOptions.url;
    // Successful responses only: a 401 or 500 must not be kept and replayed.
    const ok = reply.statusCode >= 200 && reply.statusCode < 300;
    if (req.method !== 'GET' || !pattern || !ok) {
      done();
      return;
    }
    // Only routes under the API prefix. Without this, a static file or SPA path
    // that happens to start with `/workouts` would pick up an API cache policy.
    if (prefix && pattern !== prefix && !pattern.startsWith(`${prefix}/`)) {
      done();
      return;
    }
    const header = cacheControlFor(pattern.slice(prefix.length));
    if (header) reply.header('Cache-Control', header);
    done();
  });
}
