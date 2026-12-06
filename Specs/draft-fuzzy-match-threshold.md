# Draft: fuzzy exercise matching links different lifts that share one word

Not ready. Needs a decision. Depends on PR #143
(`packages/api/src/lib/exercise-name-match.ts`).

## What happens today

When no exercise has the same normalized name, `fuzzyMatchExercise` scores
each candidate as `shared words / max(word count of either name)` (words of 1
or 2 letters ignored) and accepts a score of 0.5 or more. Two-word names that
share one word score exactly 0.5:

- "Chest Press" → "Leg Press" (when there is no Chest Press exercise)
- "Front Squat" → "Hack Squat", "Hammer Curl" → "Leg Curl"
- "Upright Row" → "Seated Row" ("seated" is stripped as a prefix, so the
  candidate is just "row": 1 shared word / 2)

A wrongly linked routine or program exercise then gets the other lift's
suggested weights and history. Ties go to the exercise with more workouts, so
the wrong link is usually a lift you do often.

This runs when a routine or program is created or imported, and again every
time `GET /routines/:id` or `GET /programs/active` meets an exercise that is
still unlinked. So a stricter rule also changes what already-saved, unlinked
entries resolve to; already-linked ones keep their link.

## Needs from Brendan

Which rule do you want?
1. Keep 0.5 as it is (accept the occasional wrong link).
2. Strictly more than half: the score must be > 0.5. All the examples above
   stop matching. Side effect: a one-word name no longer matches a two-word
   one ("Press" no longer matches "Leg Press"). "Incline Press" →
   "Incline Bench Press" (2 of 3 words) still matches.
3. Keep 0.5, but require at least 2 shared words when both names have 2 or
   more words. "Chest Press" → "Leg Press" and the squat and curl examples
   stop matching. "Press" → "Leg Press" still matches, and so does
   "Upright Row" → "Seated Row" (the candidate counts as one word).

And for whichever of 2 or 3 you pick: is it OK that an unmatched name then
stays unlinked (no suggested weight, shown as unmatched) instead of guessing?

## Change either way

- Option 1: none. Delete this draft.
- Option 2: one character in the matcher (`score >= 0.5` → `score > 0.5`),
  update the pinned test "matches at exactly 0.5" to expect no match.
- Option 3: add `&& (overlap >= 2 || Math.min(normWords.length, exWords.length) < 2)`
  to the accept condition; add tests for the pairs listed above.
