# 02: Routine JSON export and import

## Goal

Programs can already be exported and imported as JSON
(`GET /programs/:id/export`, `POST /programs/import-json` in
`packages/api/src/routes/programs.ts`). Routines can't. Add the same for
routines so a routine can be backed up or moved between installs.

Depends on spec 01 (uses the shared matcher). If 01 didn't land, skip this.

## API

`GET /routines/:id/export` → 404 if missing, else:

```json
{
  "version": 1,
  "kind": "routine",
  "name": "Push Day",
  "exercises": [
    { "name": "Bench Press", "sets": 3, "reps": "8-10" }
  ]
}
```

- `exerciseId` is NOT exported (IDs differ between installs).
- `Content-Disposition: attachment; filename="<name with non-alphanumerics → _>.json"`,
  same as programs.

`POST /routines/import-json` with that body → `201 { id, name, exercisesImported }`.

- Validation schema per `routes/sets.ts` conventions: `name` non-empty string,
  `exercises` array with ≥ 1 item, each with non-empty `name`; `sets` integer ≥ 1
  optional; `reps` string optional. `version` optional; if present it must be 1.
- `kind` optional; if present it must be `"routine"` (so a program file
  imported here gets a clear 400, not a half-empty routine).
- Each exercise is matched with the shared matcher; unmatched keep
  `exerciseId: null` (same as creating a routine from text today).
- Missing `sets` / `reps` get the same defaults `POST /routines` uses for a
  bare exercise name. Read that code; don't invent new defaults.
- Round trip: export → import gives a routine whose `GET /routines/:id` lists
  the same exercise names, sets, and reps in the same order.

## UI

On `packages/web/src/routes/routines/+page.svelte`, mirror what the programs
page does for JSON: an "Export" action per routine (downloads the file) and an
"Import JSON" file picker. Copy the programs page's patterns and error display.

## Tests

API tests for: export shape, 404, import happy path, defaults, a program file
rejected (400), bad version (400), empty exercises (400), round trip.

## Done when

Check list green; tests above exist and pass; UI builds. (Manual UI check is
for the morning review, not tonight.)
