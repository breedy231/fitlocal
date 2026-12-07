# 16: Show "last done" as whole days everywhere

## Goal

The API sends `lastPerformedDaysAgo` with one decimal (`Math.round(x * 10) / 10`
in `api/src/lib/generator.ts` and `api/src/routes/generate.ts`). The Generate
page rounds it before showing it, but the swap panel on the workout log
(`web/src/lib/workout/InlineSwapPanel.svelte:61`) prints the raw number, so
alternatives read "178.7d ago". Its `=== 0` check also misses values like 0.3,
which show as "0.3d ago" instead of a "recently" label.

Also, `routes/generate.ts` uses `daysSince = 999` for an exercise with no
history, so a never-done alternative can read "999d ago".

## Scope

In:
- A small pure helper in `packages/web/src/lib/` (for example
  `formatDaysAgo(days: number): string`) with a unit test.
- Use it in `InlineSwapPanel.svelte` and both places in
  `routes/generate/+page.svelte` (around lines 572 and 1030), so all three
  show the same wording.

Out (do not touch):
- The API values and their rounding. The generator and sorting use the decimals.
- `generator.ts` defaulting `daysSince` to 7 when there's no history (a scoring
  choice). Add one line about it to `NIGHT_TODOS.md`; don't change it.
- Any other text on those screens.

## Behavior (table test)

| days | label |
|---|---|
| 0, 0.3, 0.99 | `today` |
| 1, 1.4 | `1d ago` |
| 1.5, 2.2 | `2d ago` |
| 178.7 | `179d ago` |
| 999 or more | `never` |
| negative, NaN | `today` (clock skew; never show a negative number) |

Swap the panel's "Done recently" for the shared "today" so all screens use one word.

## Done when

- The table test passes and fails if the helper returns the raw number.
- All three call sites use the helper. `grep -rn "d ago" packages/web/src` shows
  only the helper and its test.
- `npm run build`, web tests and `svelte-check` pass.
