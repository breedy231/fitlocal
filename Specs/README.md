# Specs

Work queue for the night shift (see `NIGHT_SHIFT.md`). The agent takes specs
in filename order, one commit each, and moves finished ones to `done/`.

- `NN-short-name.md`: ready. The agent will pick it up tonight.
- `draft-*.md`: not ready. The agent ignores it.

A good spec says: the goal, what's in and out of scope, behavior including
edge cases, and how to know it's done. The more `CLAUDE.md` and
`NIGHT_SHIFT.md` already explain, the shorter a spec can be.

## Queue, December 2026

The runner sorts names as text, so `100-` would run before `86-`. The next batch
after 99 needs another scheme (for example `a01-`).

**Single fixes first: 86, 87, 88.** 86 is broken in production, 87 protects the
real dev database from the test suite, 88 can stop a program day from starting.

**Project: History (89 to 92, in order).** History is the only place to look up,
fix or delete an old workout. It makes 21 requests each time it opens, cannot
reach anything past the newest 50 workouts, can show the wrong search results,
and has no page tests although it deletes data.

1. 89 pins the page with tests and gives the list a fixed order.
2. 90 loads a workout's sets when it is opened.
3. 91 fixes stale searches, stale lists and failed loads.
4. 92 reaches older workouts.

**Project: health data and the Settings page (93 to 97, in order).** Seven copies
of the same write code have drifted, and some store zeros over real readings.
The Settings page (1120 lines) can wipe goals or drop injury entries when a
request fails. Each web step also moves its card out of the page.

1. 93 makes one function that writes a day of health data.
2. 94 moves the imports to it and stops zeros, negatives and logged payloads.
3. 95 refreshes the app after health writes; moves the import cards.
4. 96 saves only changed goals; moves the goal cards.
5. 97 keeps ids that could not be looked up; moves the exclusions card.

**Single fixes: 98, 99.** The cardio rule and the overhead injury rule.

## Queue, a01 to a12 (added 2026-12-28)

Names sort as text and 99 is used, so numbering goes on as `a01-`, `a02-`, ...
The runner takes any `.md` that is not `draft-*` or this file, and letters sort
after digits. After `a99-`, use `b01-`.

**Safety and data loss first: a01 to a03.** a01 keeps a root-level test run off
the dev database, a02 stops bulk delete from removing hidden rows, a03 makes
routine delete ask.

**Project: imports (a04, a05, in order).** The Obsidian import turns the app's own
effort lines into exercises; both importers lose what a cardio session shows.

**Single fixes: a06 to a12.** Routine text, progression after a zero-weight set,
shoulder muscle mapping (a08), Training Balance, past challenges, PDF import
errors, rest labels.

New drafts: `draft-pdf-import-in-production.md`, `draft-fitbod-multiplier.md`.

Checked and not re-proposed: assisted lifts have no e1RM on purpose (spec 59);
the Fitbod UTC offset rule is decided (spec 47).

## Queue, a13 to a22 (added 2026-12-30)

**Wrong data shown or stored: a13, a14, a15.** Obsidian import effort numbers,
what the assistant is told about cardio, goal targets of 0.

**Pins for settled questions: a16, a17.** Streak counts cardio; Fitbod
`multiplier` is not imported.

**Small fixes: a18 to a22.** a19 runs before a20 (both edit the History page).

New draft: `draft-obsidian-effort-old-rows.md`. Open question added to
`draft-assisted-stepper-limits.md`.

## Decisions (do not re-propose)

- A cardio-only day counts toward the Streak tile (a16).
- The Fitbod CSV `multiplier` is not imported; the `multiplier` column stays (a17).
- A goal weight or calorie target of 0 is refused; a stored 0 reads as unset (a15).
