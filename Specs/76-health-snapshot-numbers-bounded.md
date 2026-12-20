# 76: Health snapshot writes refuse negative values and a sleep time over 24 hours

No dependencies.

## Goal

Every number in the health write schemas (`routes/health.ts:18-33` snapshot body,
`:39-58` sync body, `:60-84` batch body) is any number. A broken Shortcut or
export can send `sleepHours: 500` or `hrv: -20`, and it is stored (the handlers
only drop zero and null) and then drawn on the charts, the 7-day averages and the
recovery modifier (`lib/recovery.ts`, which reads hrv and resting heart rate).

## Scope

In `routes/health.ts`, add limits to the three body schemas only:
- `restingHr`, `hrv`, `steps`, `calories`, `proteinG`, `bodyWeightKg`, `bodyWeightLbs`,
  `leanMassKg`, `leanMassLbs`, `waistCm`, `waistIn`: `minimum: 0`.
- `sleepHours`: `minimum: 0`, `maximum: 24`.
- `bodyFatPct` stays as is (`normalizeBodyFatPct` handles percent and fraction).
- Zero stays valid (the handlers already treat it as "not sent"); `null` stays valid.
- A batch (`/health/sync-batch`) with one bad value is refused whole, as for a
  bad date today (no partial write).
Do not touch `/health/import-apple`, `/health/auto-export`, or the sample import
body (`importSamplesBody`): their data comes from real files and has its own
parsing.

Tests (extend `routes/health.sync.test.ts` and `routes/health.ingest.test.ts`, or
the closest existing files):
- `POST /health/sync` with `hrv: -1`, `sleepHours: 24.5`, `steps: -10`,
  `bodyWeightLbs: -5` is 400 and no row is written; `sleepHours: 24`, `0`, `null`
  and a normal body are accepted (existing tests stay green).
- `POST /health-snapshots` with `restingHr: -1` is 400.
- `POST /health/sync-batch` with three good days and one `calories: -1` is 400
  and none of the four days is written.

Out: units, rounding, the ignored-fields logging, the web.

## Done when

API tests, build, lint pass.
