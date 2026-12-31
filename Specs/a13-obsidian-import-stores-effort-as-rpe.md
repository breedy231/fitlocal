# a13: Obsidian import stores "reps in reserve" the way the rest of the app reads it

No dependencies. Edits `packages/api/src/lib/obsidian-import-db.ts` and
`packages/api/src/lib/obsidian-import-db.test.ts`.

## Goal

An imported "2 reps in reserve" shows as 2 RIR. Today it shows as 8.

## Today (read in the code)

`importObsidianWorkout` writes `rpe: set.rir ?? null`, so the RIR number goes into
the `rpe` column unchanged. Every other reader and writer uses `rpe = 10 - RIR`:
`lib/workout/ExerciseCard.svelte` (`onSetRir(10 - rir)`, `currentRir`),
`routes/history/[id]/edit/+page.svelte` (the RIR input) and
`lib/workout/workout-summary.ts` (`10 - set.rpe`).

## Scope

1. Store `10 - rir`, never below 0 (`Math.max(0, 10 - rir)`). A set with no RIR
   keeps `rpe: null`.
2. Update the file's header comment to say the conversion happens here.

Stored data: only rows created by imports made after this change. **No existing row
is read, changed or deleted.** Do not add a migration or a cleanup script; rows
imported earlier are a separate question (`draft-obsidian-effort-old-rows.md`).

Out of scope: the parser in `packages/shared` (it keeps returning `rir`), the
history, log and summary screens, the Fitbod importer.

## Tests

- "flags the warmup set and applies RIR only to working sets": the three working
  sets now have `rpe === 8` (the test asserts 2 today). The warmup stays null.
- "0 reps in reserve" stores 10. An absurd "12 RIR" stores 0.
- A set with no effort line stores null.
- A workout for the same date that already exists is still skipped, and its set
  rows are unchanged.

## Done when

New tests fail before and pass after; the check list in `NIGHT_SHIFT.md` passes.
