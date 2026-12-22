# Draft: Is 0 a valid goal weight or calorie target?

**Status: draft (not ready).** Needs an answer from Brendan. Raised in the
spec 73 night report.

## The question

Spec 73 made the goals API accept 0 for target weight and target calories.
But 0 is treated differently in two places: the weight chart draws a goal line
at 0 lbs (`WeightTrendChart.svelte`), and the calorie code in
`routes/goals.ts` (around lines 144 and 254) treats 0 as "not set" (it uses
`||`). So a 0 saved by a slip behaves as unset in one place and as a real number
in another. Which meaning is right?

## Options

1. 0 means "not set" everywhere. Make the chart skip the line at 0, and have the
   API store null when given 0.
2. 0 is refused (minimum 1) for target weight and target calories. The Settings
   form shows a clear message.
3. Leave as is.

## Recommendation

Option 2 for weight and calories (a zero goal is never real; Maintenance and
Protein can also use the same rule), because it stops the mistake at the source
and does not hide it. It needs a decision about rows that already hold 0 (treat
them as unset on read). Nothing is decided until you answer.
