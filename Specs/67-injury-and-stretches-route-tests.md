# 67: Route tests for /injury and /stretches

No dependencies. Tests only; a behaviour change is made only where a test shows
a real fault, and then it is listed in the commit message.

## Goal

`lib/injury.ts` is unit tested, but the routes in `routes/injury.ts` (create or
replace, clear, preview) and `routes/stretches.ts` have no route tests. The
injury restriction filters what the generator may pick, so a wrong PUT or clear
is a silent training bug.

## Scope

In, new files in `packages/api/src/routes/`. Setup for both, as
`routes/programs.active.test.ts` does it: throwaway `DATABASE_PATH`, import
`migrate.js`, then `db.js`, register the route plugin on a Fastify instance,
call it with `app.inject`.

`injury.route.test.ts` (`injuryRoutes`; seed a few exercises with `sqlite`
inserts, for example "Barbell Overhead Press" (equipment `["barbell"]`),
"Dumbbell Bench Press" and "Pull Up"):
- `GET /injury` is `null` with nothing active.
- `PUT /injury` with a valid body (label, notes, `avoidPatterns: ['overhead']`,
  empty other lists) creates it; the response and a following `GET /injury`
  show the same fields and a `startedAt`.
- A second `PUT` with a different label updates in place: same `id` and same
  `startedAt` as the first, new label, and the `injury_restrictions` table has
  one row.
- `PUT` with `notes` omitted stores null. `PUT` with an unknown pattern value
  (`avoidPatterns: ['nope']`), an unknown muscle, a missing list, an extra
  field, or an empty label is 400 and changes nothing.
- `DELETE /injury` answers `{ cleared: true }`; `GET /injury` is then `null`;
  the row is kept with `cleared_at` set; deleting again is still 200.
- After a clear, `PUT` creates a NEW active row (a different id; compare ids,
  not times) and the table then has two rows, one cleared.
- `GET /injury/preview` with nothing active is `{ excluded: [] }`. With the
  overhead restriction active it lists "Barbell Overhead Press" with a reason
  and does not list "Pull Up".
- `POST /injury/preview` with a draft body lists the same without saving
  anything (the table is unchanged afterwards); a body missing a list is 400.
- `allowExerciseIds` wins: allow the overhead press id and it is no longer in
  the excluded list (check `restrictionReasons` in `lib/injury.ts` for the
  exact rule: an id in `avoidExerciseIds` is excluded as "Avoided exercise"
  even if it is also in `allowExerciseIds`, so assert both).

`stretches.route.test.ts` (`stretchRoutes`; no database is needed, but use the
same Fastify setup):
- `GET /stretches` without `muscleGroups` is 400.
- `?muscleGroups=chest` returns 1 to 3 stretches, all with `chest` in `muscles`,
  with unique names.
- Case and spaces are tolerated: `?muscleGroups=%20Chest%20,QUADS`.
- `?muscleGroups=,` or an unknown muscle returns `[]` with 200.
- Two calls never mutate `STRETCH_LIBRARY` (its length and order are the same
  after 20 calls).

Out: changing the restriction rules, the Settings page, adding stretches.

## Done when

Tests, build, lint pass.
