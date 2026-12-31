# a22: Deload check uses finished weeks only

No dependencies. Edits `packages/api/src/routes/recovery.ts` (`/deload-check`) and
`routes/calendar-rollups.test.ts`.

## Goal

A workout dated after this week cannot change the deload suggestion.

## Today (read in the code)

The query has no upper date bound and only the current week is dropped
(`r.week !== currentWeek`). A later-dated workout with ticked sets (a mistyped
date) becomes the "last week", and the gap before it is filled with zero weeks,
which resets the count.

## Scope

Keep only weeks before the current one (`r.week < currentWeek`). Update the
comment above the route. Read only; no stored data changes.

## Tests

In `describe('GET /deload-check')`: the four-rising-weeks setup plus one ticked
workout three weeks in the future still suggests a deload, with the same
`consecutiveWeeks` as without it (fails before). Existing tests pass unchanged.

## Done when

The new test fails before and passes after; the check list in `NIGHT_SHIFT.md`
passes.
