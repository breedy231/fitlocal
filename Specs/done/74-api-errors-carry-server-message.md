# 74: A failed request shows the server's message, not "API error: 409"

No dependencies. Web lib only (`packages/web/src/lib/api.ts`).

## Goal

`api()` ends with `if (!res.ok) throw new Error(\`API error: ${res.status}\`)`
(line 126) and throws the response body away. The API sends useful messages
(`{ error: 'A profile with that name already exists' }` from spec 66,
`{ error: 'Validation failed', details: [...] }`, the routines and programs import
messages). Settings already does `showToast(err.message || 'Failed to save')`
(`routes/settings/+page.svelte`, `saveProfile`), so today a duplicate gym name
toasts "API error: 409" and the server's sentence never shows.

## Scope

In `lib/api.ts`:
1. Export `class ApiError extends Error` with a numeric `status` and a
   `body: unknown` (parsed JSON, or `null`).
2. On a non-2xx response, read the body defensively (`await res.text()`, then
   `JSON.parse` in a try/catch; never throw from this step; an empty or HTML body
   is `null`). Message rules, first match wins:
   - body is an object whose `error` is a non-empty string and whose `details` is
     not a non-empty array: that string;
   - body `error` plus a `details` array of strings: `error` + `: ` + details
     joined with `; `;
   - otherwise `API error: <status>` (unchanged, so existing callers and tests see
     the same text when there is no usable body).
3. Throw `new ApiError(message, res.status, body)`. Nothing else in `send()`
   changes: the queueing, timeouts and `isNetworkError` logic must behave exactly
   as before (an `ApiError` is not a `TypeError`, so `isNetworkError` stays false).
4. Do not change any caller. A raw `fetch` caller (routines import, assistant page)
   is out of scope.

Tests (`lib/api.test.ts`, which already has a `json(status, data)` helper):
- 409 with `{ error: 'A profile with that name already exists' }`: message is that
  sentence, `status` 409, `err instanceof ApiError`.
- 400 with `{ error: 'Validation failed', details: ['body.name must not be empty', 'x'] }`:
  message `Validation failed: body.name must not be empty; x`.
- 500 with a plain-text or HTML body, 404 with an empty body, and a 502 with
  invalid JSON: message `API error: <status>`, no unhandled rejection.
- A queueable write (PATCH) that fails with a 400 is still not queued (same as
  today) and rejects with the new message.
- The existing tests in the file stay green unchanged.

Out: any `.svelte` file, offline-queue replay, toasts.

## Done when

Web tests, build, lint pass. (No `.svelte` file is touched.)
