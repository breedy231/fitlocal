# 83: The weekly cut progress card refreshes after a health write, not after every set

No dependencies. Edits `packages/web/src/lib/api-cache.svelte.ts` and
`api-cache.test.ts`, the same places as spec 69 (done).

## Goal

Spec 69 put `/goals/weekly-progress` on the list that every workout, set and
workout-exercise write clears. But `GET /goals/weekly-progress`
(`packages/api/src/routes/goals.ts`, from line ~252) reads only `user_goals` and
`health_snapshots` (calories, weight). Sets never change it. So each set
logged refetches it for nothing, and the thing that does change it, a health
write (a Shortcut or app sync posts to `/health...`), does not refresh it.
Result: the home page's weekly cut card can show last minute's calorie and
weight numbers until its time limit runs out. (A `/goals` write already
clears it, since `/goals` is a prefix of it.) The night agent that did spec 69
flagged this.

## Scope

In `relatedPrefixes` only:
1. Remove `'/goals/weekly-progress'` from the list pushed for `/workouts`,
   `/sets`, `/workout-exercises` writes (keep the other six and the order).
2. Add `'/goals/weekly-progress'` to the `/health` write list, after
   `'/goals/daily-nutrition'`.
Update the comment above the workout list (it names "weekly progress") so it
no longer does.

Tests in `lib/api-cache.test.ts`:
- `relatedPrefixes('/sets/12')` and `('/workouts/5')` do NOT include
  `/goals/weekly-progress` (fails before), and still include the other six
  home-page prefixes.
- `relatedPrefixes('/health/sync')` includes both `/goals/daily-nutrition` and
  `/goals/weekly-progress` (fails before).
- `relatedPrefixes('/goals')` still includes `/goals` (which covers it).
- Fix any existing assertion in that file that lists the old seven prefixes.

Out of scope: the API route, the home page, adding a cut-related prefix for
`/health` beyond this one.

## Done when

Tests, build, lint pass.
