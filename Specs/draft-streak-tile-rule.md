# Draft: what should the Streak tile on the Reports page count?

QUESTION FOR BRENDAN: the "Streak" tile (`currentStreak` from `GET /reports/summary`,
`routes/reports.ts` near line 800) is meant to count workout days in a row "allowing
1-day gaps for rest" (that is what the code comment says). The code actually lets a
chain of workout days have up to two rest days between them: a workout today, then
one 3 days ago, then one 6 days ago all count as a streak of 3. It also counts a
streak as still alive if your last workout was 2 days ago. There is no test for it.
Which rule do you want?

1. Keep it as it is (up to 2 rest days in a row; I will fix the comment and add tests
   that pin it).
2. One rest day at most between workouts (matches the comment): a workout today, then
   one 2 days ago, then one 4 days ago is a streak of 3; a 3-day gap ends it.
3. Use the same rule as the Week Warrior achievements: count weeks in a row with at
   least one workout, and show it as "N wk" on the tile.

My recommendation is 2, but it is your call. Not ready for the night shift.

## If 1 or 2 is chosen

Scope is the streak loop in `routes/reports.ts` `GET /reports/summary` only, plus
tests in `routes/calendar-rollups.test.ts` (clock frozen, as the other tests there
do) for: no workouts, workout today, last workout 2 days ago, 3 days ago, and a chain
with gaps of one and two rest days. If 3: the tile label in
`packages/web/src/routes/reports/+page.svelte:298` changes too, and the API field
name `currentStreak` stays the same (the web reads it).
