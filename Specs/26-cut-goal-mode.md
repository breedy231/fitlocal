# 26: Cut goal mode (API + shared)

## Goal

Brendan wants a real cut from Thu 2026-12-10, aiming for visible abs at
1-1.5 lb a week. Lean-out mode (#132) already trains the way a
cut should: loads stay heavy, progression is slow, no calorie-based volume trim.
What lean-out gets wrong for a cut: its weight-pace bands are too gentle, and it
blocks running (low-impact cardio only). Brendan says running is fine now.

Add a second goal mode, `'cut'`, that **trains exactly like lean-out** but is
judged on a cut's pace. Specs 27-29 add intake, running and the UI on top.

Design decision (keep it): the *training* mode stays `'leanout'` for a cut, so
every existing `mode === 'leanout'` lifting rule (generator.ts:381, :487, :599,
generate.ts:124, recovery.ts:167) applies unchanged. The goal is carried
separately in a new `goal` field.

## Scope

In:
- `packages/shared/src/nutrition.ts`: `GoalMode = 'leanout' | 'cut'`. Add
  `goal: GoalMode | null` to `TrainingModeStatus` (the goal mode that is set,
  whether on or pending; null when none). Update the doc comments.
- `packages/api/src/lib/training-mode.ts`: `resolveTrainingMode` treats
  `goal_mode === 'cut'` exactly like `'leanout'` (start date, re-entry wins,
  result mode `'leanout'`), and fills `goal`. `getTrainingMode` looks up
  re-entry for `'cut'` too. Legacy dated-cut fallback unchanged.
- `packages/api/src/routes/goals.ts`: PUT `/goals` accepts `goalMode: 'cut'`
  (schema enum + body type).
- `packages/shared/src/leanout.ts` + `packages/api/src/routes/leanout.ts`:
  when the goal is `'cut'`, weight pace uses cut bands (new constants next to
  the lean-out ones):
  - `CUT_RATE_TOO_FAST_PCT = -1.25` (faster than this = `too_fast`)
  - `CUT_RATE_ON_TRACK_MAX_PCT = -0.5` (-1.25 .. -0.5 = `on_track`)
  - `CUT_RATE_GAINING_PCT = 0.25` (-0.5 .. +0.25 = `too_slow`, above = `gaining`)
  Lean-out bands unchanged. Add `goal` to `LeanoutStatus` (copy of the mode's goal).
- `packages/api/src/lib/assistant/context.ts:89`: treat `'cut'` like
  `'leanout'`, but describe it to the assistant as "cut (lose 1-1.5 lb/week,
  keep lifts heavy, running allowed)".
- No migration: `goal_mode` is free TEXT.

Out: generator, web app, nutrition targets, legacy cut dates.

## Behavior

| goal_mode | start date | re-entry | mode | goal | pending |
|---|---|---|---|---|---|
| 'cut' | none | none | leanout | cut | null |
| 'cut' | tomorrow | none | normal (or legacy cut) | cut | starts_later |
| 'cut' | none | active | normal | cut | reentry |
| 'leanout' | none | none | leanout | leanout | null |
| null | - | - | normal/cut (dates) | null | null |

Pace, goal 'cut' (weekly % of body weight): -1.5 too_fast; -0.8 on_track;
-0.3 too_slow; +0.5 gaining. Same inputs with goal 'leanout' keep today's results
(-0.45 is on_track for lean-out, too_slow for cut).

## Done when

- `training-mode.test.ts` covers every table row; `leanout.test.ts` covers the
  four cut pace cases plus the -0.45 contrast.
- PUT `/goals` with `goalMode: 'cut'` round-trips (route test); `'bulk'` is a 400.
- Build (including `packages/shared`), API tests, web tests, lint pass;
  svelte-check passes (the web app imports these types).
- Move this file to `Specs/done/`.
