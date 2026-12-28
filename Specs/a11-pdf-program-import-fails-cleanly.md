# a11: A failed PDF import says why and leaves nothing behind

No dependencies. Edits the `/programs/import-pdf` route in
`packages/api/src/routes/programs.ts`; adds a route test.

## Goal

Replace "Internal server error" with a useful message, and never leave a half
imported program.

## Today (1 reproduced; 2 and 3 read)

1. A file `pdftotext` cannot read answers 500.
2. The production image does not install `pdftotext` (`packages/api/Dockerfile`),
   so every upload there fails the same way.
3. The program, day and exercise rows are inserted one by one with no transaction.
   The route also accepts 50 MB on a 256 MB machine.

## Scope

1. Catch errors from `parseMASPdf`, log them, and answer:
   - 503 `{ error: "PDF import isn't available on this server. Use Import JSON." }`
     when the `pdftotext` command is missing (`execSync` error with status 127);
   - 400 `{ error: "Couldn't read that PDF" }` otherwise.
2. Do all inserts in one `db.transaction`, as `/programs/import-json` does.
3. Remove the route's `bodyLimit`, so the server's 10 MB default applies.

## Tests

Mock `lib/pdf-parser.js` (the test must not need `pdftotext`): a missing command
gives 503, another error 400 (both fail before); a parsed program whose second
exercise has no name leaves no program, day or exercise row (fails before); a good
parse returns 201 with today's shape.

Out of scope: the Dockerfile (see `draft-pdf-import-in-production.md`), the
parser, the web page (it already shows the server's message).

## Done when

New tests fail before and pass after; build, API and web tests and lint pass.
