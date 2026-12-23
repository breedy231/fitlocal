/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { resolve } from '$app/paths';
import { fetchWithSoftTimeout } from '$lib/sw-network';

const CACHE = `cache-${version}`;
const API_CACHE = `api-cache-${version}`;
// Manifest paths have no leading slash; resolve() makes them absolute.
const ASSETS = [...immutable, ...assets].map(({ path }) => resolve(path));
// The SPA shell. adapter-static's fallback index.html isn't in `immutable`
// or `assets`, and every client-side route (/log/12, /history, …) is served that
// same page, so it has to be precached for the PWA to cold-start offline.
const APP_SHELL = '/';
const API_CACHE_MAX = 50;
// Soft: after this, serve a cached copy if one exists. Hard: give up on the
// network entirely. Slow gym connections routinely take longer than the soft
// timeout, so an uncached request must not fail there.
const NETWORK_TIMEOUT_MS = 3000;
const NETWORK_HARD_TIMEOUT_MS = 20000;

const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(async (cache) => {
        await cache.addAll(ASSETS);
        // Separate from addAll so a failed shell fetch doesn't block the
        // install (the offline cold start just stays unavailable).
        await cache.add(APP_SHELL).catch(() => {});
      })
      .then(() => sw.skipWaiting())
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(async (keys) => {
      for (const key of keys) {
        if (key !== CACHE && key !== API_CACHE) await caches.delete(key);
      }
      await sw.clients.claim();
    })
  );
});

/**
 * Network-first with a soft timeout (see lib/sw-network.ts): a slow response
 * falls back to cache, but with nothing cached we keep waiting on the live
 * request instead of inventing a 503. Successful responses refresh the cache.
 */
async function networkFirstWithTimeout(request: Request): Promise<Response> {
  const cache = await caches.open(API_CACHE);

  const response = await fetchWithSoftTimeout({
    fetch: async (signal) => {
      const res = await fetch(request, { signal });
      if (res.ok) {
        // Cache the response (clone since body can only be read once)
        cache.put(request, res.clone()).then(() => evictApiCache(cache));
      }
      return res;
    },
    cached: () => cache.match(request),
    softTimeoutMs: NETWORK_TIMEOUT_MS,
    hardTimeoutMs: NETWORK_HARD_TIMEOUT_MS,
  });
  if (response) return response;

  // Network really failed and nothing is cached
  return new Response(JSON.stringify({ error: 'Offline' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Keep API cache under max size by evicting oldest entries */
async function evictApiCache(cache: Cache) {
  const keys = await cache.keys();
  if (keys.length <= API_CACHE_MAX) return;

  // Remove oldest entries (first added = first in keys list)
  const toRemove = keys.length - API_CACHE_MAX;
  for (let i = 0; i < toRemove; i++) {
    await cache.delete(keys[i]);
  }
}

/**
 * Page navigations: network-first so a deploy is picked up right away, but
 * fall back to the precached shell when there's no (or a dead) connection.
 */
async function navigate(request: Request): Promise<Response> {
  const response = await fetchWithSoftTimeout({
    fetch: (signal) => fetch(request, { signal }),
    cached: () => caches.match(APP_SHELL, { cacheName: CACHE }),
    softTimeoutMs: NETWORK_TIMEOUT_MS,
    hardTimeoutMs: NETWORK_HARD_TIMEOUT_MS,
  });
  return response ?? Response.error();
}

sw.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  if (event.request.mode === 'navigate' && url.origin === location.origin) {
    event.respondWith(navigate(event.request));
    return;
  }

  // API requests: network-first with timeout + cache fallback
  if (url.origin === location.origin && url.pathname.startsWith('/api/')) {
    event.respondWith(networkFirstWithTimeout(event.request));
    return;
  }

  // Static assets: cache-first
  if (url.origin === location.origin) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        return cached || fetch(event.request);
      })
    );
  }
});

// Web Push events (#78) — daily briefing notifications from the sender script
sw.addEventListener('push', (event) => {
  let data: { title?: string; body?: string; url?: string };
  try {
    data = event.data?.json() ?? {};
  } catch {
    data = { body: event.data?.text() ?? '' };
  }
  const title = data.title ?? 'FitLocal';
  const body = data.body ?? '';
  const url = data.url ?? '/';
  event.waitUntil(
    sw.registration.showNotification(title, {
      body,
      tag: 'daily-briefing',
      renotify: true,
      data: { url },
    })
  );
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url: string = (event.notification.data as { url?: string })?.url ?? '/';
  event.waitUntil(
    sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      if (sw.clients.openWindow) {
        return sw.clients.openWindow(url);
      }
    })
  );
});

// Rest timer notification scheduling — fires reliably even when tab is backgrounded
let restTimerId: ReturnType<typeof setTimeout> | null = null;

sw.addEventListener('message', (event) => {
  if (event.data?.type === 'SCHEDULE_REST_NOTIFICATION') {
    if (restTimerId) clearTimeout(restTimerId);
    const { delayMs, title, body } = event.data;
    restTimerId = setTimeout(() => {
      sw.registration.showNotification(title ?? 'Rest Complete', {
        body: body ?? 'Time for your next set',
        tag: 'rest-timer',
        renotify: true,
      });
      restTimerId = null;
    }, delayMs);
    return;
  }
  if (event.data?.type === 'CANCEL_REST_NOTIFICATION') {
    if (restTimerId) { clearTimeout(restTimerId); restTimerId = null; }
    sw.registration.getNotifications({ tag: 'rest-timer' }).then(ns => ns.forEach(n => n.close()));
    return;
  }
  if (event.data?.type === 'INVALIDATE_API_CACHE') {
    const prefix = event.data.pathPrefix as string;
    caches.open(API_CACHE).then(async (cache) => {
      const keys = await cache.keys();
      for (const req of keys) {
        const url = new URL(req.url);
        if (url.pathname.startsWith(`/api${prefix}`)) {
          await cache.delete(req);
        }
      }
    });
  }
});
