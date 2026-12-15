# Draft: what should /programs/active say for a program with no days?

QUESTION FOR BRENDAN: if the active program has zero days (all days deleted, or
an empty import), `GET /programs/active` in `routes/programs.ts` computes
`days[currentDayIndex % days.length]` (a modulo by zero), finds nothing and
answers `500 {"error":"Invalid day index"}`. Checked 2026-12-15: still true,
pinned in `programs.active.test.ts` ("a program with no days answers 500").
A 500 is wrong for a data state the user can reach. Which of these do you want?
1. 409 with a message ("Program has no days"); the web shows its "no next
   workout" state.
2. 200 with the program and `nextDay: null`, same shape the page already handles
   when there is nothing to do.
3. Refuse to activate (or to leave activated) a program with no days.

Need from the answer: the status code or shape, and what the programs page and
the generate page's program picker should show. Check how the web reads this
route before writing the spec.
