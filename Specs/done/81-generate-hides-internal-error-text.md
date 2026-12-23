# 81: Generate route stops sending raw internal errors to the screen

No dependencies. Shares `routes/generate.ts` and `routes/generate.route.test.ts`
with spec 84 only through the generate page (different files); no conflict.

## Goal

`GET /generate-workout` wraps generation in `try { ... } catch (err: any) { return
reply.status(400).send({ error: err.message }) }` (`packages/api/src/routes/generate.ts`,
the last lines of the handler, about line 128). Since spec 74 the generate page
puts the server's `error` text straight into a toast. So any unexpected failure
(a `TypeError` such as "Cannot read properties of undefined", or SQLite text such
as "no such column") now appears on the phone as a toast, and is reported as a
client error (400) instead of a server error. Only one thrown error is a real
client mistake: `generator.ts` line ~403 `Unknown day type: ${dayType}. Use upper,
lower, or fullbody.`

I did not run a repro (no `node_modules` in the planning worktree); the catch
block is plain to read.

## Scope

1. In the catch block of `/generate-workout` only: if `err` is an `Error` whose
   message starts with `Unknown day type`, keep the current 400 with that message.
   For anything else, rethrow (`throw err`) so the shared error handler in
   `lib/http.ts` logs it and answers the opaque 500 `{ error: 'Internal server error' }`.
   Do not change `lib/http.ts` and do not change the generator's own messages.
2. Check the same pattern in the other `catch (err: any)` blocks of
   `routes/generate.ts` (`/generate-workout/replace` and the cardio route near
   line ~247). If one forwards `err.message` the same way, apply the same rule;
   if there is no such block, say so in the commit message.

Tests:
- `routes/generate.route.test.ts` already has an unknown day type case (about
  line 121): keep it, it must still be 400 with `/Unknown day type/`.
- New file `routes/generate.errors.test.ts`: same temp-DB setup as
  `generate.route.test.ts`, with `vi.mock('../lib/generator.js', ...)` so
  `generateWorkout` throws `new TypeError('secret internal detail')`. Expect
  status 500, body `{ error: 'Internal server error' }`, and that the body text
  does not contain `secret internal detail`. The route must be registered with
  `applyErrorHandler(app)` (as the other route tests do) or the 500 shape is
  Fastify's default; match what the existing tests do. This test must fail
  before the change (it gets 400 with the secret text).

Out of scope: the web toasts, other routes, validation wording.

When done, remove the `NIGHT_TODOS.md` line that begins
`packages/api/src/routes/generate.ts:129 catch-all`.

## Done when

New test fails before and passes after; build, API tests, lint pass.
