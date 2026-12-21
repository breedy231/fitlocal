# 73: PUT /goals refuses malformed dates and negative numbers

No dependencies.

## Goal

`updateGoalsBody` (`routes/goals.ts:9-22`) checks only that the cut dates are
strings, and the numbers are any number. `PUT /goals { cutStartDate: "soon" }` is
stored. `GET /goals/daily-nutrition` and the cut card compare the cut dates as
text with today's date (`today >= g.cut_start_date`, line ~124), so a malformed
date silently turns the cut off or on. `goalModeStartDate` already has a date
pattern; the two cut dates do not. Negative calories, protein, weight or max heart
rate are stored too (`maxHr` is used for the heart-rate zones in `routes/hr.ts:122`).

## Scope

In `routes/goals.ts`:
1. `cutStartDate` and `cutEndDate`: `type: ['string','null']` plus
   `pattern: '^\\d{4}-\\d{2}-\\d{2}$'` (same as `goalModeStartDate`), and in the
   handler a non-null value that is not a real day (`isCalendarDate` from
   `lib/dates.ts`, so `2026-02-31` fails) answers
   `400 { error: 'Validation failed', details: ['<field> must be a real calendar date (YYYY-MM-DD)'] }`.
   Do the same for `goalModeStartDate`. Do the check before any write.
   (AJV turns `null` into `""` for a string-only type; the type here allows null, and
   `pattern` is only applied to strings, so null still clears the field. Confirm in a test.)
2. `maintenanceCalories`, `targetCalories`, `targetProteinG`, `targetWeightKg`,
   `maxHr`: add `minimum: 0` (null still clears; the web sends `0` for a cleared
   box only when the text is "0", which stays valid).
3. Leave the rule "cut end before cut start" alone (not decided).

Tests (extend `routes/goals.test.ts`, its `PUT /goals` describe):
- `cutStartDate: 'soon'`, `'2026-13-01'`, `'2026-02-31'` and `''` are 400 and the
  stored goals are unchanged (GET before and after).
- `cutStartDate: '2026-03-01'` is accepted; `null` clears it (existing test stays green).
- `targetCalories: -1`, `maxHr: -5`, `targetWeightKg: -0.5` are 400; `0` is accepted.
- A 400 writes nothing even when other fields in the same body are valid.

Out: the settings page, goal mode logic, the cut-dates ordering rule.

## Done when

API tests, build, lint pass.
