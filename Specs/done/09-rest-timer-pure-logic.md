# 09: Rest timer countdown rules as tested pure functions

## Goal

Which timer starts after a set is tested (`rest-plan.ts`). How it then counts
down is not: all of it lives inside
`packages/web/src/lib/workout/RestTimer.svelte`, and the web test setup has no
DOM or component runner (`vitest.config.ts`: `environment: 'node'`). Move the
arithmetic and the fire-once decisions into a pure module with tests, and have
the component call it. **No behaviour change.**

## Scope

In:
- New `packages/web/src/lib/workout/rest-timer.ts` and
  `rest-timer.test.ts`.
- `RestTimer.svelte` calls the new functions in place of its inline
  expressions.

Out:
- Any change to what the user sees or feels: tick interval (250ms), the
  vibration patterns, notification text, the 2s "GO!" flash, service-worker
  messages, markup and classes.
- `StretchPhase.svelte` (it has its own `formatTime`; leave it).
- Adding a DOM test environment or a component-testing library.

## Functions (each replaces one existing inline expression; read the component first)

- `remainingSeconds(endTimeMs: number, nowMs: number): number`: today
  `Math.max(0, Math.ceil((restEndTime - Date.now()) / 1000))` in the interval
  callback, and the same `Math.ceil` in `handleVisibilityChange`.
- `shouldWarn(secondsLeft: number, alreadyWarned: boolean): boolean`: today
  `restTimeLeft <= 10 && restTimeLeft > 0 && !hasVibrated10s`.
- `isRestOver(secondsLeft: number): boolean`: `secondsLeft <= 0`.
- `formatRestTime(seconds: number): string`: the component's `formatTime`
  (`m:ss`).
- `restProgressPercent(totalSeconds: number, secondsLeft: number): number`:
  today `restTotalTime > 0 ? ((restTotalTime - restTimeLeft) / restTotalTime) * 100 : 0`
  in the markup.

Keep the state (`$state` variables, the interval, `restNotificationFired`) in
the component. Only the expressions move.

## Tests (pin current behaviour; the table is the spec)

`remainingSeconds`: end = now + 90_000 → 90; now + 89_001 → 90 (rounds up);
now + 1 → 1; exactly now → 0; now − 5_000 → 0 (never negative).

`shouldWarn`: (10, false) → true; (11, false) → false; (1, false) → true;
(0, false) → false; (5, true) → false. A 10s rest warns on its first tick:
`shouldWarn(remainingSeconds(now + 10_000, now), false)` is true.

`isRestOver`: 0 → true; −1 → true; 1 → false.

`formatRestTime`: 0 → `"0:00"`; 5 → `"0:05"`; 60 → `"1:00"`; 90 → `"1:30"`;
600 → `"10:00"`; 3725 → `"62:05"` (minutes are not wrapped into hours).

`restProgressPercent`: (90, 90) → 0; (90, 45) → 50; (90, 0) → 100;
(0, 0) → 0 (no divide by zero).

A simulated run, no fake timers needed: for a 30s rest, step `nowMs` in 250ms
steps from start to start + 31s, applying the functions the way the component
does; assert the warn fires exactly once (at the first step where 10 seconds
are left) and "over" first becomes true at the step that reaches the end time.

## Done when

- `RestTimer.svelte` contains no `Math.ceil(` and no local `formatTime`.
- `cd packages/web && npx svelte-check@4 --threshold error` is clean.
- New tests pass; check list green.
- Morning review (cannot be checked tonight): tick a set on the phone, watch
  the countdown, the 10-second buzz, and "GO!".
