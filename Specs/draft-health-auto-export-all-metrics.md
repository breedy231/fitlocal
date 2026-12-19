# Draft: Health Auto Export stores every metric FitLocal tracks (not only steps)

**Status: draft (not ready).** Logged 2026-12-19 at Brendan's request. Two
things are needed before this becomes a numbered spec:

1. **A real payload fixture.** The metric names, units and the sleep shape
   must come from the app's real JSON v2 output, not from guesses. Daytime
   step: in Health Auto Export, export the same metrics once to Files as JSON
   v2 (Summarize On, Day grouping, last 2 days), and commit a trimmed copy with
   the values changed to
   `packages/api/src/lib/__fixtures__/health-auto-export-v2.json`.
   Names seen in the first live run (2026-12-19, from the `ignoredMetrics`
   log line): `heart_rate_variability`, `resting_heart_rate`,
   `sleep_analysis`, `weight_body_mass`. No body fat, lean mass or waist
   metric was sent that day (likely no readings in the 2-day window); add
   those mappings only once the fixture shows their names. Units and the
   `sleep_analysis` shape are still unknown.
2. **Brendan's answer on sleep:** which number counts as "sleep hours" (total
   asleep, or in bed)? It must match what the Shortcut stores today, or the
   7-day averages jump on the day the source changes.

## Goal

Brendan set the automation to send all health metrics (2026-12-19). Today
`POST /api/health/auto-export` stores only `step_count` and reports the rest
as `ignoredMetrics`. Extend it so the app can replace the FitLocal Sync
Shortcut for the body and recovery fields, one field at a time.

## Scope (once ready)

In:
- `packages/api/src/lib/health-auto-export.ts`: add `METRICS` entries that
  map to `health_snapshots` columns (`packages/api/src/schema/index.ts`):
  `hrv` (ms), `restingHr` (bpm), `sleepHours`, `bodyWeightKg`, `bodyFatPct`,
  `leanMassKg`, `waistCm`. Use the names and units from the fixture. Convert
  units on the way in (DB is kg and cm; the app may send lb or in). Give each
  a sane `maxPerDay` / range check like steps has.
- Per-field day rule. Steps are summed within a day. That is wrong for the
  rest: weight, body fat, lean mass and waist take the latest reading of the
  day; HRV and resting HR take the day's value as sent (one summarized
  reading). Sleep uses its own shape (from the fixture); attribute a night to
  the date the Shortcut uses today (check `/health/sync` and the Shortcut
  docs in HEALTHKIT.md).
- `packages/api/src/routes/health.ts`, the `/health/auto-export` handler:
  write every parsed field, not only `steps`. Keep the "whole day replaces,
  part day only raises" rule for steps only. For the other fields a sent value
  replaces the stored one. Never overwrite a stored value with null or 0.
  Keep logging dates and counts only, never values.
- Tests next to the existing `health.auto-export.test.ts`, driven by the
  committed fixture: each field lands in the right column and unit, a lb
  weight converts to kg, a day with no reading for a field leaves it alone.
- HEALTHKIT.md "Phone setup": say which fields come from the app, and that a
  field leaves the Shortcut only after the two have matched for a few days.

Out of scope:
- `calories` and `proteinG`. They come from the MyFitnessPal copy job
  (mfp-copy), not from Health. Do not map dietary energy or protein here.
- Removing anything from the Shortcut (Brendan does that on the phone).
- Workouts / HR samples (they have their own routes).

## Done when

The fitlocal check list in NIGHT_SHIFT.md passes, the fixture-driven tests
pass, and after deploy one "Run Now" response shows the mapped metrics gone
from `ignoredMetrics`.
