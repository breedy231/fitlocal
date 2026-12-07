# 05: One tolerant parser for JSON list columns

## Goal

`exercises.primary_muscles`, `secondary_muscles` and `equipment` are JSON
arrays stored as text. `GET /workouts/:id` in
`packages/api/src/routes/workouts.ts` (about lines 257–259) reads them with

```ts
typeof r.ex_primary_muscles === 'string' ? JSON.parse(r.ex_primary_muscles || '[]') : (r.ex_primary_muscles ?? [])
```

No try/catch and no array check: one exercise row with malformed text makes
every workout containing it return 500 (the log page cannot open), and valid
non-array JSON (`"chest"`, `{}`) is passed through as if it were a list.
`packages/api/src/routes/generate.ts` already has a tolerant `parseMuscles`.
Move that into a shared module and use it at every raw site.

## Scope

In:
- New `packages/api/src/lib/json-list.ts` exporting
  `parseStringList(raw: unknown): string[]`:
  - an array → its string items (non-strings dropped);
  - a non-empty string → `JSON.parse` it; an array result → its string items;
    anything else, or a parse error → `[]`;
  - `null`, `undefined`, `''`, numbers, objects → `[]`.
  Never throws.
- New `packages/api/src/lib/json-list.test.ts`.
- Replace these sites (this is the full list of unguarded or duplicated
  parses of these columns; confirm with
  `git grep -n "JSON.parse" -- packages/api/src ':!*.test.ts'`):
  1. `routes/workouts.ts` `GET /workouts/:id`: `primaryMuscles`,
     `secondaryMuscles`, `equipment` (three lines).
  2. `routes/generate.ts` top of file: delete the local `parseMuscles`, import
     `parseStringList`, use it where `parseMuscles(e.primary_muscles)` is
     called in `GET /generate-workout/replace`.
  3. `routes/generate.ts` `matchesEquip` inside the same route: the inline
     `try { const v = JSON.parse(equipment); if (Array.isArray(v)) tags = v; }`
     becomes `const tags = parseStringList(equipment);`.

Out (leave exactly as they are; note them, don't touch them):
- `lib/generator.ts` `parseEquip`, `lib/injury.ts` `parseEquipment` and
  `parseList<T>`: already tolerant, and `parseList` is not a string list.
- `routes/reports.ts` (~line 604): parses a `GROUP_CONCAT`, a different format.
- `migrate.ts` (~line 161): a one-off migration that has already run.
- `lib/assistant/`.
- Drizzle `mode: 'json'` reads (`db.select().from(schema.exercises)`, used by
  `/exercises` and `/exercises/search`) do their own `JSON.parse`. Not this
  spec. Add one line about it to `NIGHT_TODOS.md`.
- No schema change, no data repair.

## Tests (write first)

`json-list.test.ts`: a table covering `null`, `undefined`, `''`, `'[]'`,
`'["chest","back"]'`, `'{bad'`, `'"chest"'`, `'{}'`, `'42'`,
`'[1,"barbell",null]'` → `['barbell']`, an actual array `['a', 2]` → `['a']`,
a number, an object.

In `packages/api/src/routes/log-flow.test.ts`, next to the existing
"each alternative carries its primaryMuscles" test and in the same style
(`sqlite.prepare('UPDATE exercises SET ...')`, restore in `finally`): on one
exercise set `primary_muscles = '{bad'`, `secondary_muscles = '"chest"'`,
`equipment = '[1,"barbell"]'`; start a workout with it; `GET /workouts/:id`
must be 200 with `exercise.primaryMuscles` `[]`, `secondaryMuscles` `[]`,
`equipment` `['barbell']`. This test must fail (500) before the change.
Also: a row with good data reads back unchanged.

## Done when

`git grep -n "function parseMuscles" -- packages/api/src` finds nothing;
`routes/workouts.ts` has no `JSON.parse` in the `GET /workouts/:id` handler;
the existing "primaryMuscles … unreadable" test still passes untouched; check
list green.
