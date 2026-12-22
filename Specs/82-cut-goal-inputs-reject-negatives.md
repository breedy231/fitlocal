# 82: Cut goal fields in Settings cannot be negative

No dependencies. Touches `packages/web/src/routes/settings/+page.svelte` and a new
small lib file; nothing else in tonight's queue edits the settings page.

## Goal

The four number inputs in the Cut Phase card (Maintenance, Daily Target,
Protein Target, Goal Weight; `+page.svelte` around lines 585-625) have no
`min`. Since spec 73 the API refuses a negative value for any of them with a
400, so typing `-5` makes the whole "Save" fail, and the dates and the other
fields do not save either. Spec 74 makes the toast show the server's text, but
the server text is the raw validation path ("body/targetCalories must be >= 0"),
which means little on a phone. The field should stop the mistake first.

## Scope

1. New file `packages/web/src/lib/cut-goal-form.ts` (pure, unit tested):
   `export function cutGoalsError(fields: { maintenance: string; targetCal: string; protein: string; weightLbs: string }): string | null`.
   For each non-empty field, parse as a number; if it is not finite or is below
   0, return a plain sentence naming the field, for example
   `"Daily Target must be 0 or more."` (use the labels shown in the card:
   Maintenance, Daily Target, Protein Target, Goal Weight). Empty strings are
   fine (they save as null). Return `null` when all are fine. First bad field wins,
   in the card's order.
2. In `settings/+page.svelte`: add `min="0"` to the four inputs (leave `type`
   as is), and at the top of `saveCutGoals()` call `cutGoalsError(...)`; if it
   returns text, `showToast(text, 'error')` and return without calling the API
   and without setting `cutSaving`.
3. Do not change how values are parsed or sent, the dates, or the goal-mode choice.

Tests, new `packages/web/src/lib/cut-goal-form.test.ts`:
- all empty: `null`; normal values (`'2200'`, `'1800'`, `'180'`, `'175'`): `null`.
- `'-1'` in each field returns the message naming that field (four cases).
- `'abc'` is rejected; `'0'` is accepted.
- two bad fields: the first in card order is reported.

Out of scope: whether `0` should be a valid target (that is
`Specs/draft-zero-goal-targets.md`), the server schema, any other settings card.

When done, remove the `NIGHT_TODOS.md` line that begins
`packages/web/src/routes/settings/+page.svelte:~588-618`.

## Done when

New tests pass; build, web tests, lint, and `svelte-check` (a `.svelte` file changed) pass.
At 430px width the card layout is unchanged (only attributes were added).
