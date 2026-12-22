# 79: Pin the Streak tile rule with tests and fix its comment

No dependencies.

## Goal

Brendan's decision (2026-12-20): keep today's Streak behaviour. The tile
(`currentStreak` from `GET /reports/summary`) counts workout days in a row with
up to 2 rest days between workouts, and the streak is still alive if the last
workout was within that gap of today (a workout 2 days ago still counts). The
code comment says "allowing 1-day gaps for rest", which is wrong. Fix the comment
and pin the real rule with tests so it cannot drift. No behaviour change.

## Scope

In:
1. `packages/api/src/routes/reports.ts`, `GET /reports/summary`, the streak
   block (search for `Current streak`; about line 800 to 815): replace the
   comment with the real rule, for example "Current streak: workout days in a
   row with at most 2 rest days between them; alive while the last workout was
   at most 2 days ago (today, yesterday or 2 days ago)". Do not change the code:
   `daysBetween(wDate, checkDate) <= 2`, then `checkDate = addDays(wDate, -1)`.
2. Tests in `packages/api/src/routes/calendar-rollups.test.ts` (new describe
   block `GET /reports/summary currentStreak`, clock frozen with `freeze`, workouts
   via `logWorkout`; a mid-day Wednesday such as `2099-12-09T18:00:00Z` is
   fine, Central date 2099-12-09):
   - No workouts: `currentStreak` 0.
   - Workout today: 1.
   - Last workout 2 days ago: 1 (still alive).
   - Last workout 3 days ago: 0.
   - Today, then 2 days ago, then 4 days ago (gaps of one rest day): 3.
   - Today, 3 days ago, 6 days ago (gaps of two rest days): 3.
   - Today, then 4 days ago (three rest days): 1; the older one does not join.
   - Two workouts on the same date count once.
   - A cardio-only or not-performed day does not count (use the same
     `STRENGTH_ONLY` / performed rules the query uses; look at how an existing
     test in this file seeds a cardio exercise, or skip this case if none does).
   If a test's result differs from the numbers above, the code and the numbers
   disagree: re-read the loop and fix the test only if it is the arithmetic;
   do NOT change streak behaviour, and note it in the commit message instead.

Out of scope: changing the rule, the tile label, the web page, any other field
in `/reports/summary`.

## Done when

Comment matches the code; the new tests pass; build and lint pass.
