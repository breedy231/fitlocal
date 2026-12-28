# a10: A challenge met in the last hours of a month is still completed

No dependencies. Edits `packages/api/src/routes/challenges.ts`; adds a route test.

## Goal

A monthly challenge whose target was met is marked completed even if the app's
home page was not opened again before the month ended.

## Today (reproduced)

Only `GET /challenges/current` completes a challenge, and only the current
month's. A past month with `completed = 0` and a met target stays that way in
`/challenges/history`, and does not count for the challenge achievements.

## Scope

1. In `GET /challenges/current`, first (before the "not enough data" returns),
   take rows with month before the current one and not completed (`completed` is 0
   or NULL). When
   `computeCurrentValue(type, month) >= targetValue`, set `completed` and
   `completedAt`.
2. `completedAt` is `<date of the last performed workout in that month, first 10
   characters>T12:00:00.000Z`
   (the style of the volume migration in `migrate.ts`).
3. Never clear a completed flag, never touch targets, never create challenges for
   past months. A second request changes nothing.

No migration. This only adds the flag and time on rows that met their target.
The response shape is unchanged.

## Tests

`migrate.ts` on a temp `DATABASE_PATH`, made-up data, one case per type: met past
month becomes completed with that date (fails before); unmet stays open; an
already completed row keeps its `completedAt`; unticked sets do not count.

Out of scope: how targets are picked, the achievements route, the web app.

## Done when

New tests fail before and pass after; build, API and web tests and lint pass.
