# 12: Fuzzy matching needs two shared words between multi-word names

Depends on PR #143 (`packages/api/src/lib/exercise-name-match.ts`) being on
main; if that file does not exist, skip this spec.

## Goal

`fuzzyMatchExercise` links different lifts that share one word: "Chest Press"
matches "Leg Press" at a score of exactly 0.5, and the routine or program
entry then inherits the wrong lift's history and suggested weights. Decided by
Brendan (Dec 6, 2026): keep the 0.5 threshold, but require two shared words
when both names have two or more words. A name that fails stays unlinked
(`null`); never guess.

## How words are counted (unchanged)

Both the query and each candidate go through `normalizeExName` (lowercase,
parentheticals removed, one leading equipment/position word such as
`barbell`, `cable`, `seated`, `standing` removed, known plurals singularized).
The result is split on spaces and **only words longer than 2 characters are
kept**. Call the two lists `normWords` (query) and `exWords` (candidate);
`overlap` is the number of `normWords` found in `exWords`;
`score = overlap / max(normWords.length, exWords.length)`. All of that stays.

## The change (word-overlap fallback only)

Today a candidate is accepted when `score >= 0.5`. New accept condition:

```ts
score >= 0.5 && (overlap >= 2 || Math.min(normWords.length, exWords.length) < 2)
```

Nothing else changes: the exact-normalized-match step that runs first, the
"higher score wins, equal scores go to more `workouts`, then first candidate"
tiebreak, the `null` for empty names, and `normalizeExName` itself. Update the
comment above the function to state the rule.

## Before / after (verified against the real normalizer; each row is a test)

| Query | Candidate | Word lists | Before | After |
|---|---|---|---|---|
| Chest Press | Leg Press | [chest, press] / [leg, press] | links | **null** |
| Front Squat | Hack Squat | [front, squat] / [hack, squat] | links | **null** |
| Hammer Curl | Leg Curl | [hammer, curl] / [leg, curl] | links | **null** |
| Cable Crossover Low | Crossover Pulley | [crossover, low] / [crossover, pulley] | links | **null** |
| Upright Row | Seated Row | [upright, row] / [row] ("seated" is stripped) | links | links |
| Dumbbell Curl | Hammer Curl | [curl] / [hammer, curl] | links | links |
| Press | Leg Press | [press] / [leg, press] | links | links |
| Leg Press | Press | [leg, press] / [press] | links | links |
| Incline Press | Incline Bench Press | 2 shared of 3 | links | links |
| Incline Chest Fly | Incline Fly | 2 shared of 3 | links | links |
| Upright Row | Bent Over Row | 1 shared of 3 | null | null |
| Squats | Squat | exact normalized match | links | links |
| Barbell Bench Press | Bench Press | exact normalized match | links | links |

Also test:
- Exact normalized match is untouched by the rule: query "Leg Press" with
  candidates "Leg Press" (0 workouts) and "Chest Press" (50) → "Leg Press".
- Tiebreak still works among candidates that pass: query "Hammer Rope Curl"
  with "Hammer Strap Curl" (1 workout) and "Rope Hammer Pull" (5), both 2/3 →
  the 5-workout one, in either list order.
- A rejected candidate does not block a valid one: query "Chest Press" with
  "Leg Press" (99 workouts) and "Incline Chest Press" (0; 2 shared of 3) →
  the second.
- Query "Chest Press" with only "Leg Press" (99 workouts) → `null`: history
  never rescues a one-word overlap.

## Tests to update in `exercise-name-match.test.ts` (from spec 01)

- `'matches at exactly 0.5'` (pinned as "KNOWN HAZARD", Cable Crossover Low →
  Crossover Pulley): change it to expect `null`, rename it to say a single
  shared word between two multi-word names no longer links, and drop the
  hazard comment.
- Add a new "matches at exactly 0.5" case that is still valid: "Press" →
  "Leg Press".
- Every other existing test must pass unchanged. If one does not, stop and
  write it up in `NIGHT_TODOS.md` instead of editing it.

Write the table rows as tests first and confirm the four bold rows fail
before the change.

## Out of scope

- Re-linking or un-linking anything already stored. Entries saved with an
  `exerciseId` keep it. Entries stored unlinked are re-resolved on read by
  `GET /routines/:id` and `GET /programs/active`, so they will follow the new
  rule automatically; that is intended.
- `matchForPdfImport` (spec 11) keeps its own rule on top of this function.
- The plural regexes, the prefix list, the 0.5 threshold, the >2-character
  word filter.
- Removing the matching line from `NIGHT_TODOS.md` is fine; nothing else there.

## Done when

All table rows and the extra cases are tests and pass; routine and program
route tests pass unchanged (if one relied on a one-word link, report it in
`NIGHT_TODOS.md`, do not weaken the rule); check list green.
