# 27: Maintenance estimate from real intake and weight trend

## Goal

The stored `maintenanceCalories` is a guess. Logged intake and the weight
trend don't agree with it (logged intake is far below it while weight goes up),
so either logging misses a lot or the guess is wrong. A cut needs the real number.

Estimate maintenance from what he logged and what the scale did, and say
plainly when logging is too incomplete to trust.

## Scope

In:
- A pure function in `packages/shared/src/leanout.ts` (or a new
  `packages/shared/src/intake.ts`, exported from the shared index):
  `estimateMaintenance(days, today)` over the last `INTAKE_WINDOW_DAYS = 28`
  days (today excluded, since today's log is partial). Input rows:
  `{ date, calories | null, bodyWeightKg | null }` from `health_snapshots`.
  - A day is **logged** when `calories >= INTAKE_MIN_LOGGED_KCAL = 1200`.
  - Weight change = mean of weigh-ins in the last 7 days of the window minus
    mean of weigh-ins in the first 7 days, in lb (kg × `KG_TO_LBS`).
  - `estimatedMaintenance = avgLoggedCalories - (weightChangeLb * 3500 / spanDays)`,
    where `spanDays` = days between the two 7-day window midpoints. Round to the
    nearest 10.
  - `suggestedTargetCalories = max(1700, round50(estimatedMaintenance - 600))`.
  - Trustworthy only when **logged days ≥ 21** and **each 7-day end has ≥ 2
    weigh-ins**. Otherwise `estimatedMaintenance` and `suggestedTargetCalories`
    are null and `reason` says which rule failed:
    `'not_enough_logged_days'` or `'not_enough_weigh_ins'`.
  - Return `{ windowDays, loggedDays, avgLoggedCalories, weightChangeLb,
    estimatedMaintenance, suggestedTargetCalories, reason }`.
- `GET /leanout-status` (`packages/api/src/routes/leanout.ts`) adds an
  `intake` field with that result. One query for the window, not one per day.
- It does NOT change any stored target. It's advice shown in the UI (spec 29).

Out: changing targets automatically, the web app, the iOS Shortcut.

## Behavior

| case | result |
|---|---|
| 28 days logged at 2,500 kcal, weight flat | maintenance 2,500; suggested 1,900 |
| 28 days at 2,500, weight +2 lb over ~21 days between midpoints | ≈ 2,500 − (2×3500/21) = 2,170 (≈ 2,170) |
| 28 days at 2,000, weight −3 lb | ≈ 2,500 |
| only 15 logged days | nulls, reason `not_enough_logged_days` |
| 1 weigh-in in the first 7 days | nulls, reason `not_enough_weigh_ins` |
| days under 1,200 kcal | not counted as logged, not in the average |
| suggested would be 1,600 | clamped to 1,700 |

Dates are calendar dates (America/Chicago); use `lib/dates.ts` / the shared
helpers, never `new Date().toISOString()` for "today".

## Done when

- Unit tests for every row (pure function, no DB), plus one route test with
  `createTestDb()` that the `intake` field appears in `/leanout-status`.
- Build, API tests, web tests, lint pass.
- Move this file to `Specs/done/`.
