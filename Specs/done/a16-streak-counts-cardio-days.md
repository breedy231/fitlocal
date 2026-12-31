# a16: Pin that a cardio-only day keeps the streak

No dependencies. Test only. Decided: cardio counts.

## Goal

The Streak tile counts a day with only cardio as a training day. No test says so,
so a later change to the filter could drop it unnoticed.

## Scope

In `packages/api/src/routes/calendar-rollups.test.ts`, inside
`describe('GET /reports/summary currentStreak')`, add tests. No product code
changes. Create the cardio exercise inside the test and clean it up in a
`finally`, as the mobility-only test there does.

## Tests

- A workout today with one ticked set of "Rollup Test Treadmill" only: streak 1.
- Lift two days ago plus that cardio-only day today: streak 2.
- The same cardio set not ticked: streak 0.

These pass on today's code; that is the point. To show they can fail, temporarily
exclude cardio from the streak query, run them, and undo it before committing.

## Done when

The check list in `NIGHT_SHIFT.md` passes and `routes/reports.ts` is unchanged.
