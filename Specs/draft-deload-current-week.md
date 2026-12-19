# Draft: should the deload check count the current, unfinished week?

QUESTION FOR BRENDAN: `GET /deload-check` compares weekly volume across the
last 8 weeks, and the newest week it sees is THIS week, which is only partly
done. Early in the week this week's volume is small, so it is lower than last
week and the "weeks in a row going up" count drops to 0 until you have lifted
enough to pass last week. Late in the week the same count can jump up. Which do
you want?

1. Ignore the current week until it is over (use only finished weeks). The
   deload message then changes only once a week, on Monday. Simple, steady.
2. Keep counting this week, but only once it has passed last week's volume
   (otherwise skip it, so a quiet Monday does not hide a real streak). The
   message can appear mid-week.
3. Leave it as it is.

My recommendation is 1, but it is your call. Not ready for the night shift.

## If 1 or 2 is chosen

Scope is `routes/recovery.ts` `/deload-check` only (spec 65 changes the same
loop first: fill skipped weeks, and a rise needs a non-empty earlier week).
Add tests in `routes/calendar-rollups.test.ts` `GET /deload-check` with the clock
frozen on a Tuesday and on a Sunday.
