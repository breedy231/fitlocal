# Draft: which day does a Fitbod row with a UTC offset belong to?

QUESTION FOR BRENDAN: do real Fitbod exports write the Date column with a UTC
offset, such as `2025-03-09 23:40:00 +0000`? If yes, a Chicago evening session
is filed under the NEXT day today, because the importer keeps only the text
before the first space (`routes/import.ts`). Pinned as
`it.todo('decide which day a row with a UTC offset ...')` in
`routes/import.fitbod.test.ts:163`.

Changing the rule has a cost: history already imported was filed under the
current rule and the import dedupes by date. A re-import after the change
would create duplicate sessions for the shifted days. So the choice is:

1. Leave it. Close the `it.todo` with a comment saying so.
2. Convert the timestamp to the Central date from now on, and accept that a
   re-import of old files may duplicate the sessions near midnight UTC.
3. Convert, and also make the dedupe match either date for the same
   exercise and sets.

The night agent can not see a real export. Send one sample row (dates only,
no weights) to settle it.
