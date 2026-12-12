# 35: The assistant's "today" is the Central date

## Goal

Two places in the assistant build "today" with server-local getters. The
server runs in UTC, so from 7pm Central (6pm in winter) both return tomorrow:

- `packages/api/src/lib/assistant/tools.ts:13` `todayLocal()`, used at line 70
  by the `log_body_weight` tool. "I weighed 181" said at 8pm writes the weight
  to tomorrow's `health_snapshots` row.
- `packages/api/src/lib/assistant/context.ts:17` builds `today` for the line
  `Current date: ...` (line 76) the model reads, so it also names tomorrow.

CLAUDE.md says to use `localDate()` (`packages/api/src/lib/dates.ts`, also
re-exported from `session-window.ts`) for a user-facing date in the API.

## Scope

In:
- Replace both inline builders with `localDate()`. Delete `todayLocal`.
- `packages/api/src/lib/assistant/tools.test.ts` has its own `today()` helper
  (line 17) built the same wrong way. Replace it with `localDate()` too.
- Tests with `vi.useFakeTimers()` / `vi.setSystemTime()`:
  - at `2026-12-10T02:30:00Z` (8:30 pm CST on Dec 9), `log_body_weight` writes
    the row dated `2026-12-09`, and a second call the same evening updates that
    row (still one row for the day);
  - at `2026-07-02T04:30:00Z` (11:30 pm CDT on Jul 1) it writes `2026-07-01`;
  - `assembleContext()` contains `Current date: 2026-12-09` at the first time.
  Restore real timers in `afterEach`.

Out: every other date use in the assistant, the tool schemas, prompts, and
anything outside these two files and the test.

## Done when

- The new tests fail on the old code and pass on the new.
- `npm run build -w packages/shared`, `npm run build`, API and web tests, and
  lint pass.
