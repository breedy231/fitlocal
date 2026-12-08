# 21: Delete NIGHT_TODOS lines that are already fixed

## Goal

`NIGHT_TODOS.md` still lists five problems that earlier specs fixed. Delete
those lines so the morning review does not chase ghosts. Docs only.

## Scope

In: `NIGHT_TODOS.md`. Delete exactly these five lines (match by their start):

1. `- packages/api/src/routes/programs.ts:103 loadMatchCandidates ...`
   Fixed by spec 11: `programs.ts` now calls `loadMatchCandidates(db)` once,
   above the loops, with the comment "The loops below only insert program rows".
2. `- packages/api/src/routes/programs.ts:105 hand-rolled exact match ...`
   Fixed by specs 01 and 11: the loop calls the shared `matchForPdfImport`
   from `exercise-name-match.ts`; no `toLowerCase()` compare is left in `programs.ts`.
3. `- packages/api/src/routes/routines.ts:~198 POST /routines accepts ...`
   Fixed by spec 04: the handler returns 400 when `lines.length === 0`;
   `routines.create.test.ts` covers it.
4. `- packages/web/src/routes/programs/+page.svelte:99 revokeObjectURL ...`
   Fixed by spec 10: `downloadBlob` in `packages/web/src/lib/download.ts`
   revokes in a `setTimeout`, and the page uses it. No direct `revokeObjectURL`
   call is left under `packages/web/src` except in that helper and its test.
5. `- packages/web/src/routes/programs/+page.svelte:188 and routines/+page.svelte file input ...`
   Fixed by spec 10: the inputs use `class="sr-only"` (not `hidden`), and
   their `<label>` has `focus-within:ring-2`.

Before deleting each line, re-check its evidence in the code (`grep`). If one
is NOT as described, keep that line and say so in the commit body.

Out (leave in `NIGHT_TODOS.md`, do not edit):
- The Drizzle `mode: 'json'` line (`exercises.ts:65 ...`). Fixing it changes
  what the `/exercises` routes return and how they write, so it needs its own
  decision.
- The plural-normalization line (`exercise-name-match.ts:34-40`).
- Lines owned by other specs: 17 removes the Overhead Press and Romanian
  Deadlift lines, 18 removes the stretch/foam-roll line, 20 removes the two
  `recovery.ts` lines. If one of those is still present when this runs, leave it.

## Done when

- Only those five lines are gone from `NIGHT_TODOS.md`; `git diff --stat`
  shows that file only.
- Check list green (nothing else changed, so this is a sanity run).
