# 86: The PDF program import sends the API key

No dependencies. Edits `packages/web/src/routes/programs/+page.svelte` and adds
one component test.

## Goal

Importing a PDF program works in production. Today it cannot.

## Today (reproduced in a component test)

`handlePdfImport` calls `fetch` itself and sends only a content type. With
`fitlocal_api_key` = `test-key` in localStorage, picking a PDF calls:

    http://localhost:3000/api/programs/import-pdf   headers: {"Content-Type":"application/pdf"}

There is no `Authorization` header. In production every `/api` route needs one
(`packages/api/src/lib/auth.ts`), so the answer is a 401. The JSON import next
to it uses `api()`, which adds the key.

## Scope

1. In `handlePdfImport`, replace the raw `fetch` and its error handling with
   `api<...>('/programs/import-pdf', { method: 'POST', headers: { 'Content-Type':
   'application/pdf' }, body: buffer })`. `api()` keeps a caller's content type,
   adds the key, throws the server's own message, and clears the related caches.
   Type the result with the three fields the page reads (`name`,
   `daysImported`, `exercisesImported`).
2. Delete the page's private copy of `getApiBase` if nothing else on the page
   uses it. If something does, import it from `$lib/api`.
3. Leave the messages, toasts and layout as they are.

## Tests

New `packages/web/src/routes/programs/import.component.test.ts` (follow
`routes/settings/goal-mode.component.test.ts`, but keep the real `$lib/api` and
stub global `fetch`, answering the GETs with empty data):
- With a key stored, choosing a PDF sends one POST to `/programs/import-pdf`
  whose headers hold `Authorization: Bearer test-key` and
  `Content-Type: application/pdf` (fails before: no Authorization).
- A 400 with `{"error":"No text found"}` shows that sentence.
- After either outcome the file input is enabled again.
jsdom's `File` has no `arrayBuffer`; give the test file object its own.

Out of scope: the PDF parser, the Apple Health upload (spec 95).

## Done when

New tests fail before and pass after; build, API and web
tests and lint pass; `svelte-check` shows 0 errors.
