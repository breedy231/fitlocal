# Draft: Should a cardio-only day count toward the Streak tile?

**Status: draft (not ready).** Needs an answer from Brendan. Raised in the
spec 79 night report.

## The question

The Streak tile on the home/reports page counts days in a row that you trained,
with up to 2 rest days allowed between workouts. Today a day with only cardio
(a treadmill walk, a run) counts as a training day, the same as a lifting day.
Only stretching and foam-rolling days are left out. Spec 79 kept this and
pinned the rest of the rule. Is a cardio-only day meant to keep the streak alive?

## Options

1. Keep it (cardio counts). Simple; a run in a lean-out or cut phase keeps the
   streak. No code change; add one test that pins it.
2. Cardio does not count; only lifting days do. The streak then means "lifting
   consistency". Change the streak query in `routes/reports.ts` (the
   `currentStreak` block) to use a lifting-only filter, and add tests.
3. Cardio counts only while a lean-out or cut is on (runs are part of the plan
   then, see `lib/runs.ts`). More rules to explain on the tile.

## Recommendation

Option 1. During a cut the plan asks for runs, so a run day is a real training
day; the tile's label is "Streak", not "Lifting streak". If you want a lifting
streak, add it as a second number later instead of changing this one.
Nothing is decided until you answer.
