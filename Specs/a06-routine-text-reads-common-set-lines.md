# a06: Routine text reads rep ranges, list markers and "each"

No dependencies. Edits `packages/api/src/routes/routines.ts` and
`routes/routines.create.test.ts`.

## Goal

A trainer's pasted list gives the right names, sets and reps.

## Today (reproduced through `POST /routines`)

Each of these is stored as the whole line for a name, with 3 sets of "10", and
so matches no exercise:
`Bench Press 3x8-12`, `3x8-12 Barbell Row`, `Curl 3x10 reps`, `Lunge 3x10 each`.
`1. Squat` and `- Deadlift` keep the marker in the name.

## Scope

1. Before parsing, strip one leading list marker: `-`, `*`, `•`, or one or two
   digits followed by `.` or `)`, and then at least one space. "1.5 Rep Squat"
   and "90/90 Stretch" stay as written.
2. Reps may be a range `8-12` (hyphen or en dash, spaces allowed). Store it as
   `"8-12"`.
3. After the reps, allow `reps` (dropped) and `each` or `each side` (kept:
   store `"10 each"`), for both line orders.
4. The 1 to 20 sets rule and its message are unchanged. A line that is only a
   marker is skipped; if no lines remain, use the existing 400.

The Start button reads `targetReps` with `parseInt`, so "8-12" starts at 8.

## Tests

Each line above, both orders where it applies (fail before). Existing tests pass
unchanged. A bare name still gets 3 x "10".

Out of scope: timed sets (`3x30s`), the JSON import, stored routines, matching.

## Done when

New tests fail before and pass after; build, API and web tests and lint pass.
