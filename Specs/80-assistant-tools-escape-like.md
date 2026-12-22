# 80: Assistant exercise lookups match the typed text literally

No dependencies. Shares `lib/assistant/tools.ts` and `tools.test.ts` with nothing else tonight.

## Goal

`get_exercise_history` and `get_swap_suggestions` (`packages/api/src/lib/assistant/tools.ts`,
lines ~84-87 and ~126-128) build `%${name.trim().toLowerCase()}%` and run
`lower(name) LIKE ${like}`. In SQL `LIKE`, `%` and `_` are wildcards, so a model
that passes `"100%"` or `"t_bar"` matches the wrong exercise (`_` matches any
single character, `%` matches anything). `routes/exercises.ts` and `routes/workouts.ts`
already fixed this with `likeContains()` from `lib/sql-like.ts` plus `ESCAPE '\'`
(spec 70); the assistant tools were left out of that spec.

I did not run a repro (no `node_modules` in the planning worktree). Reading the
code is enough: the pattern is not escaped and there is no `ESCAPE` clause.

## Scope

In `lib/assistant/tools.ts` only:
1. Import `likeContains` from `../sql-like.js`.
2. In both functions, build the pattern with `likeContains(name.trim().toLowerCase())`
   and add `ESCAPE '\\'` to the query the same way `routes/exercises.ts` does
   (copy its template-literal form exactly, including the escaping of the
   backslash inside the `sql` tag).
3. Behaviour for plain names is unchanged: still a loose substring match, still
   `ORDER BY length(name) ASC LIMIT 1`.

Tests in `lib/assistant/tools.test.ts` (it already builds a throwaway DB and
seeds exercises; extend the seed with two made-up names, for example
`'Tbar Row'` and `'T-Bar Row'`, and one with a percent sign such as
`'100% Effort Sled Push'` if the seed table allows it; otherwise insert them
inside the test):
- `get_exercise_history` with `name: 't_ar'` finds nothing ("No exercise found")
  where the old code matched `Tbar Row` through the `_` wildcard. Must fail
  before the change.
- `get_exercise_history` with `name: '100%'` finds only the exercise whose name
  contains a literal `100%`, not whichever shortest name matches `%100%%`.
- `get_swap_suggestions` with `exerciseName: '%'` answers "No exercise found
  matching" (a lone `%` used to match every row).
- A plain name that worked before (`'bench'`) still works.

Out of scope: `NIGHT_TODOS.md` edits other than the one below, the tool
definitions sent to the model, any other route.

When done, remove the `NIGHT_TODOS.md` line that begins
`packages/api/src/lib/assistant/tools.ts:86,127 build an unescaped LIKE`.

## Done when

New tests fail on the old code and pass on the new; build, API tests, lint pass.
