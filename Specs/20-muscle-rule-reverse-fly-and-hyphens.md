# 20: Muscle rule: reverse-fly names and hyphenated names

## Goal

Spec 14 fixed most of `MUSCLE_KEYWORDS` in `packages/api/src/lib/recovery.ts`.
Three name shapes are still filed under the wrong muscle. Pin the correct
answers with a table test, then change three patterns.

Run this after specs 14, 17 and 18 (it is numbered after them). Spec 18 owns
the mobility rule (`MOBILITY_PATTERN`); do not touch it here.

## The bugs (all verified against origin/main)

1. A fly lookbehind only excludes "reverse/back/delt/deltoid" when that word is
   directly before "fly". So rear-delt flies with other words in between still
   hit `chest`: "Reverse Pec Deck Fly" (also hits bare `pec`), "Rear Delt
   Machine Fly" (chest + shoulders), and "Reverse Cable Crossover" (hits
   `cable.?crossover`). These are rear-delt work, so they belong to `shoulders`.
2. The `curl` lookbehinds on `biceps` use `\s`, which misses a hyphen. "Lying
   Leg-Curl" and "Hamstring-Curl" are filed under biceps as well as hamstrings.
3. `bench(?!\s+dip)` on `chest` misses "Bench-Dip" (a triceps exercise).

Checked and NOT bugs (do not "fix"): "Dumbbell Reverse Fly" is already
`['shoulders']`; "Single-Leg Curl" is already `['hamstrings']` (its space
before "Curl" is a real space); a bare "Crossover" is `[]` today and stays `[]`.

## Scope

In:
- `recovery.ts`: the `chest`, `shoulders` and `biceps` entries of
  `MUSCLE_KEYWORDS`. Nothing else in the file.
- `recovery.test.ts`: one new `describe` appended at the end of the file.
- `NIGHT_TODOS.md`: delete the two lines that start
  `- packages/api/src/lib/recovery.ts:13` and `- packages/api/src/lib/recovery.ts:17`.

Out (do not touch): the other seven entries, the order of keys, spec 14's
tables, `mobility.ts`, `scripts/muscle-backfill/*`.

## Tests first (rows of table A must fail before the fix)

Append `describe('getMusclesForExercise: reverse flies and hyphens', ...)` with
`it.each` over both tables, asserting the exact array with `toEqual`. Run it
before editing `recovery.ts`: every table A row must fail, every table B row
must pass. If a table B row fails before the fix, stop, leave the code alone and
write it up in `NIGHT_TODOS.md`.

Table A (wrong today):

| Name | Today | Expected |
|---|---|---|
| Reverse Pec Deck Fly | `['chest']` | `['shoulders']` |
| Rear Delt Machine Fly | `['chest','shoulders']` | `['shoulders']` |
| Reverse Cable Crossover | `['chest']` | `['shoulders']` |
| Lying Leg-Curl | `['biceps','hamstrings']` | `['hamstrings']` |
| Hamstring-Curl | `['biceps','hamstrings']` | `['hamstrings']` |
| Bench-Dip | `['chest','triceps']` | `['triceps']` |

Table B (must not change):

| Name | Expected |
|---|---|
| Dumbbell Reverse Fly | `['shoulders']` |
| Single-Leg Curl | `['hamstrings']` |
| Crossover | `[]` |
| Pec Deck | `['chest']` |
| Pec Deck Fly | `['chest']` |
| Cable Crossover | `['chest']` |
| Reverse Leg Crossover | `[]` |
| Reverse Barbell Curl | `['biceps']` |
| Reverse Grip Bench Press | `['chest']` |
| Close-Grip Bench Press | `['chest']` |
| Incline Dumbbell Fly | `['chest']` |
| Butterfly | `['chest']` |

## Fix

Replace exactly these three entries. These were run against every row of spec
14's tables and the tables above: all pass, nothing else moves.

```ts
chest: /^(?!.*\b(?:reverse|rear|back|delt|deltoid)\b.*(?:fly|pec|crossover)).*?(?:bench(?![\s-]+dip)|fly|pushup|push.?up|cable.?crossover|pec|chest.?press|(?<!arnold\s)(?:machine|cable|dumbbell|barbell)\s+press(?!\s+(?:leg|shoulder|calf|hip)))/i,
shoulders: /shoulder.?press|lateral.?raise|front.?raise|face.?pull|rear.?delt|reverse.?fly|back.?fly|reverse.?pec.?deck|reverse.?cable.?crossover|arnold|upright.?row|ohp|military/i,
biceps: /(?<!leg[\s-])(?<!hamstrings?[\s-])curl|hammer(?!\s*strength)|preacher/i,
```

Notes: the `^(?!...)` guard makes the whole chest rule skip a name that has
reverse/rear/back/delt before a fly, pec or crossover, wherever they sit. The
`.*?` after it lets the rest match anywhere, as before. If a row still fails
with these exact patterns, do not invent a different pattern: mark that row
`it.fails` with a one-line comment and add a line to `NIGHT_TODOS.md`.

## Blast radius (for the morning review)

None of the six table A names is in the real catalogue
(`scripts/muscle-backfill/names.json`, 381 names). Verified: running all 381
names through the old and new patterns changes none of them. So today no logged
exercise moves; this protects names Brendan adds or imports later. Re-verify
with a throwaway loop over `names.json` (do not commit it). If any name
changes, stop and write it up in `NIGHT_TODOS.md` instead of committing.

## Done when

- Table A failed before the fix and passes after; table B passes before and after.
- Spec 14's existing table test still passes untouched.
- `git diff --stat`: only `recovery.ts`, `recovery.test.ts`, `NIGHT_TODOS.md`.
- Check list green.
