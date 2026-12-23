# 95: Health data written from the app shows up at once

Step 3 of 5 of the health data project. No hard dependency (93 and 94 are API
only). Edits `routes/settings/+page.svelte` and
`routes/assistant/+page.svelte`; adds `lib/settings/ImportsCard.svelte` and tests
(all under `packages/web/src`).

## Goal

After an Apple Health upload, or a weight logged through the assistant, the home
page and reports show the new numbers. The Fitbod card says what really happens.
The two import cards leave the 1120-line Settings page.

## Today

1. Reproduced: with `/health-snapshots` cached, a successful Apple Health upload
   causes 0 new requests for it. `handleHealthExport` uses raw `fetch` and never
   calls `invalidateAfterMutation`. `api()` does that by itself.
2. Read: the assistant's `log_body_weight` tool writes `health_snapshots`. The
   page shows the tool event but clears no cache, so the home weekly cut card
   stays old until its time limit.
3. Read: the Fitbod card says "duplicates are created as new entries".
   `routes/import.ts` in fact skips dates that already have a workout, and
   answers `workoutsSkipped` and `rowsSkippedInvalidDate`, which are not shown.

## Scope

1. Move the Fitbod Import and Apple Health Import cards, with their state and
   handlers, to `lib/settings/ImportsCard.svelte`, in the same place and with the
   same markup. Settings renders `<ImportsCard />`.
2. Apple upload: use `api('/health/import-apple', { method: 'POST', headers:
   { 'Content-Type': 'application/zip' }, body: buffer })`. Keep the size check,
   result text, stale dates and "missing" messages as they are.
3. Assistant: on a `tool` event named `log_body_weight`, call
   `invalidateAfterMutation('/health/sync')`. The server sends the event after
   the tool has run, and only for tools that write; this is the only one. The
   event does not say whether the tool failed; a needless refresh is harmless.
4. Fitbod text: "Upload a Fitbod CSV export to import workout history.
   Re-importing is safe: days that already have a workout are skipped." The
   result adds ", skipped N days that already had a workout" when
   `workoutsSkipped` > 0 and ", N rows had no valid date" when
   `rowsSkippedInvalidDate` > 0. The first counts dates, the second CSV rows.
5. Clear the CSV input after an import, so the same file can be chosen again
   (the zip input already does this).
6. If the Settings page's own `getApiBase` is now used only for the sync address,
   import it from `$lib/api` instead.

## Tests

- `lib/settings/ImportsCard.component.test.ts`: with `/health-snapshots` cached
  through the real `cachedGet`, a successful upload requests it again (fails
  before); the upload carries the API key; a file that is too large sends
  nothing; a server error shows its sentence; a Fitbod answer with skipped days
  shows the count.
- An assistant page component test with a stubbed event stream: a
  `log_body_weight` event makes a cached `/goals/weekly-progress` request again;
  a reply with no tool event does not.
- `goal-mode.component.test.ts` passes.

When done, remove the `NIGHT_TODOS.md` line that begins
`packages/web/src/routes/assistant/+page.svelte: assistant's log_body_weight`.

Out of scope: how the cards look, the daily sync guide, the import routes.

## Done when

New tests fail before and pass after; build, API and web
tests and lint pass; `svelte-check` shows 0 errors.
