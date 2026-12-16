# 55: An active program with no days answers 200 with no day

## Goal

Brendan's decision (2026-12-15): `GET /programs/active` for a program with zero
days must answer 200 with the program and "no next day", not a 500. Today
`routes/programs.ts` computes `days[active.currentDayIndex % days.length]`
(a modulo by zero), finds nothing, and answers `500 {"error":"Invalid day index"}`.
`programs.active.test.ts` pins that ("a program with no days answers 500 ...").
A program can reach zero days after its days are deleted (the import routes
already refuse to create one).

Naming: Brendan wrote `nextDay: null`. The response has no `nextDay` field; the
next workout day is the field `day`. So the empty answer is `day: null`. Do not
rename `day`.

## Scope

In, API (`packages/api/src/routes/programs.ts`):
- In the `GET /programs/active` handler, after `days` is loaded and before the
  modulo: if `days.length === 0`, return
  `{ program: { id, name }, dayIndex: 0, totalDays: 0, day: null, cardio: null }`
  with status 200. (`cardio` is null too; do not compute the cardio plan.)
- Keep `500 Invalid day index` only for the case that cannot now happen
  (days exist but the index finds none): leave that line as it is.
- `POST /programs/active/advance` has the same modulo: `(currentDayIndex + 1) % 0`
  is NaN. With zero days, answer 200 `{ dayIndex: 0, totalDays: 0 }` and do not
  write to `active_program`.

In, shared (`packages/shared/src/programs.ts`):
- `ActiveProgram.day` becomes `(ProgramDay & { exercises: ActiveProgramExercise[] }) | null`,
  with a one-line comment: null when the program has no days.
- Add `export type ActiveProgramWithDay = ActiveProgram & { day: NonNullable<ActiveProgram['day']> };`
- Rebuild shared (`npm run build -w packages/shared`).

In, web. Three pages read `/programs/active` and use `.day.name` or
`.day.exercises`; each must handle `day === null`:
- New `packages/web/src/lib/active-program.ts`:
  `readyProgram(p: ActiveProgram | null | undefined): ActiveProgramWithDay | null`
  returns `p` when `p?.day` is set, else null. Test in `active-program.test.ts`:
  null, undefined, a program with a day, a program with `day: null`.
- `routes/+page.svelte` (home): `activeProgram = $derived(readyProgram(programCache.data))`.
  A program with no days then looks exactly like no program: the big button
  opens the day sheet ("Customize workout"), and the "Active Program" card is
  not shown.
- `routes/generate/+page.svelte`: `activeProgram = $derived(readyProgram(programCached.data))`,
  and the `mode` derivation at "Mode: program > routine ..." uses `activeProgram`
  instead of `programCached.data`. The picker then shows no Program tab and
  falls through to Routine or Freestyle, as when there is no active program.
- `routes/programs/+page.svelte`: the "Active Program" banner stays (so the
  user can still deactivate it) but when `active.day` is null the "Next: ..."
  line reads "No days in this program" in place of the day name and "Day x of y".
  The "View program" link stays.
- `routes/programs/[id]/+page.svelte` only reads `program.id`: no change.

Tests:
- `programs.active.test.ts`: flip "a program with no days answers 500 ..." to
  expect 200 and `{ program: { id, name }, dayIndex: 0, totalDays: 0, day: null, cardio: null }`.
  Fix the comment above it.
- Add: `POST /programs/active/advance` on a zero-day program answers 200
  `{ dayIndex: 0, totalDays: 0 }` and the stored `current_day_index` is unchanged.
- Existing `calendar-rollups.test.ts` pointer tests pass unchanged.

Out: refusing to activate an empty program, the import routes, a message about
how to add days.

## Done when

Tests, build, lint and svelte-check pass.
