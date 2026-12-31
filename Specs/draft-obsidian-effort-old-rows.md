# Draft: Repair the effort numbers on sets imported from Obsidian text?

**Status: draft (not ready).** Needs an answer from Brendan. Found while writing
spec a13.

## The question

Until spec a13, `POST /import/obsidian` stored the reps-in-reserve number in the
`rpe` column as it was, so those sets show the wrong RIR (2 shows as 8). Have you
imported workouts this way, and do you want the old rows corrected?

## Options

1. Leave them. Only new imports are right.
2. A day session looks at production, finds the imported rows, and corrects them
   once. There is no column that marks a set as imported from text, so the rows
   have to be identified by eye first. Not work for the night agent.

## Recommendation

Option 1 unless you use the RIR history of those days. Nothing is decided until you
answer.
