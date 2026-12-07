// The rest timer's arithmetic and fire-once decisions, kept pure so they are
// unit-tested without the component (RestTimer.svelte owns the state, interval,
// vibration and notifications).

/** Whole seconds until `endTimeMs`, rounded up, never negative. */
export function remainingSeconds(endTimeMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((endTimeMs - nowMs) / 1000));
}

/** Buzz once when 10 seconds or fewer are left (and any are left). */
export function shouldWarn(secondsLeft: number, alreadyWarned: boolean): boolean {
  return secondsLeft <= 10 && secondsLeft > 0 && !alreadyWarned;
}

export function isRestOver(secondsLeft: number): boolean {
  return secondsLeft <= 0;
}

/** "m:ss". Minutes are not wrapped into hours. */
export function formatRestTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/** How much of the rest has elapsed, 0-100; 0 when there is no total. */
export function restProgressPercent(totalSeconds: number, secondsLeft: number): number {
  return totalSeconds > 0 ? ((totalSeconds - secondsLeft) / totalSeconds) * 100 : 0;
}
