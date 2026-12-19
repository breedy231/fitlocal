# 66: Equipment profile routes: duplicate name and unknown id answer properly, with tests

No dependencies. The equipment-profile routes have no tests today.

## Goal

`routes/equipment-profiles.ts` has two faults and no test file:
1. `equipment_profiles.name` has a UNIQUE index (`idx_ep_name` in `migrate.ts`).
   `POST /equipment-profiles` or `PUT /equipment-profiles/:id` with a name that
   already exists (for example a second "Travel") throws a SQLite constraint
   error, and there is no error handler, so the API answers a bare 500 and the
   Settings page shows a generic failure. It should answer 409 with a message.
2. `DELETE /equipment-profiles/:id` for an id that does not exist answers 204
   (success) when two or more profiles exist, because the delete matches no row.
   It should answer 404, like GET and PUT do.

## Scope

In, `packages/api/src/routes/equipment-profiles.ts`:
1. Before inserting or updating, check for another profile with the same name
   (case-insensitive: compare `lower(name)`; for PUT ignore the profile's own
   id). On a clash answer `409 { error: 'A profile with that name already exists' }`.
   The UNIQUE index stays the backstop, so also catch a constraint error from
   the write and map it to the same 409 (a race, or a differently-cased clash
   the index sees as distinct).
2. `name` in both body schemas also gets `pattern: '\\S'` so a blank name is a
   400. Store the trimmed name.
3. `DELETE`: look up the id first; unknown id is `404 { error: 'Not found' }`.
   Keep the "cannot delete the last profile" 400 (check order: unknown id 404
   first, then last-profile 400).

Tests (API, Vitest), new file `routes/equipment-profiles.test.ts`. Follow
`routes/programs.active.test.ts` for setup (throwaway `DATABASE_PATH`, `migrate.js`,
register `equipmentProfileRoutes`, `app.inject`). `migrate.ts` seeds "Full Gym"
and "Travel", so a fresh DB has two profiles:
- GET list returns the two seeded profiles ordered by id; GET /:id returns one;
  unknown id is 404.
- POST creates (201) and the new profile appears in the list; POST with a
  missing `availableEquipment`, an extra field, or a blank name is 400.
- POST with the name "Travel", and with "travel", is 409 and the list is
  unchanged.
- PUT renames; PUT with the same name as itself is fine (200); PUT to another
  profile's name is 409; PUT with an empty body is 400; unknown id is 404.
- DELETE removes a profile (204); unknown id is 404; deleting down to one
  profile, then the last one, is 400 and the profile remains.

Out: the Settings page, how profiles are used by the generator, schema changes
(do not alter the index).

## Done when

Tests, build, lint pass.
