# 94: Health imports never store a zero or negative reading, or log the payload

Step 2 of 5 of the health data project. Depends on 93. Edits
`packages/api/src/routes/health.ts`, `routes/hr.ts`,
`routes/workout-sessions.ts` and tests.

## Goal

The three multi-day imports follow the rule the single-day routes already state
in `routes/health.ts`: zero and null mean "not sent", and a reading below zero is
broken. Also, no request body reaches the logs.

## Today (all reproduced, made-up values)

1. A day holds weight 70, steps 5000, HRV 40. `POST /health/sync-batch` with 0
   for all three stores 0 for all three.
2. A day holds weight 70. `POST /health/import-samples`
   `{"type":"bodyWeight","samples":[{"date":"2026-01-06","value":0}]}` stores 0.
   With `type: steps` and `value: -50` it stores -50.
3. A day holds steps 5000, weight 70, calories 2000. A `/health/import-apple`
   zip with that day's steps 0, weight 0 and calories -5 stores 0, 0 and -5.
4. `import-samples` says it keeps the latest body weight, but takes the last one
   in the list. 71 at 08:00 followed by 72 at 06:00 stores 72.
5. A body `POST /hr-samples` cannot read, `{"sampels":[{"t":"...","bpm":143}]}`,
   puts 143 in the log: the warning includes `preview`, the first 200 to 300
   characters of the body. `POST /workout-sessions` does the same.
   `/health/sync` already keeps values out of the logs on purpose.

## Scope

1. `sync-batch`, `import-samples`, `import-apple`: replace their row code with
   `saveHealthDay` from spec 93. Keep each one's transaction, response shape and
   log lines. A `sync-batch` day whose values are all 0 or null keeps its action
   in the answer and still gets a row when it is new, as today.
2. `import-samples`: skip a sample below zero and count it in `samplesSkipped`,
   as it already does for a bad date. Skip a zero without counting it, before
   averaging or picking the latest. A day with nothing left is not written and
   not counted in `daysAggregated`. Do not refuse the whole request: one bad
   sample must not lose years of good ones.
3. `import-samples`, for `bodyWeight`, `leanMass`, `waist` and `bodyFat`: take
   the sample with the greatest `date` text. On a tie (or dates without a time)
   the later one in the list wins, as now.
4. `import-apple`: drop negative values in the parser
   (`lib/health-xml-parser.ts`) where a record's number is read, for the metrics
   it stores, so they do not enter sums, averages or `latestByMetric`. Zeros can
   stay in the parser; the writer ignores them.
5. `hr.ts` and `workout-sessions.ts`: log the debug object without `preview`.
   The 400 answer keeps it: only the sender sees that. `topLevelKeys` are names
   and can stay in the log.

Rows already stored with 0 are not touched: that is a data change to decide
separately. Say so in the commit.

## Tests

- One test for each numbered case above; all fail before.
- `import-samples` HRV of 0 and 40 on one day stores 40, not 20.
- Steps -50 and 1000 on one day stores 1000 with `samplesSkipped: 1`.
- Log capture as in `health.sync-logging.test.ts`, for both routes; also check
  that the 400 body still has `preview`.
- Existing health, HR and session tests pass.

Out of scope: negative numbers inside a valid workout session, clean-up of
stored rows, new metrics.

## Done when

New tests fail before and pass after; build, API and web tests and
lint pass.
