// Settings: the Off / Lean-out / Cut choice (#132, spec 29). Pure, so it is unit tested.
import type { GoalMode, TrainingModeStatus } from 'fitlocal-shared';

export type GoalChoice = 'off' | GoalMode;

export const GOAL_CHOICES: { value: GoalChoice; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'leanout', label: 'Lean-out' },
  { value: 'cut', label: 'Cut' },
];

export function choiceFromGoal(goalMode: GoalMode | null | undefined): GoalChoice {
  return goalMode ?? 'off';
}

/** Body of PUT /goals for a choice. The start date only applies while a mode is on. */
export function goalModePayload(
  choice: GoalChoice,
  startDate: string,
): { goalMode: GoalMode | null; goalModeStartDate: string | null } {
  if (choice === 'off') return { goalMode: null, goalModeStartDate: null };
  return { goalMode: choice, goalModeStartDate: startDate || null };
}

/** "On now" / "Starts <date>" / "Waiting for re-entry…" for the saved goal; null when off or still loading. */
export function goalModeStatusText(saved: GoalMode | null | undefined, t: TrainingModeStatus | null): string | null {
  if (!saved || !t || t.goal !== saved) return null;
  if (t.mode === 'leanout') return 'On now';
  if (t.pending?.reason === 'starts_later') {
    return `Starts ${new Date(t.pending.startDate + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}`;
  }
  if (t.pending?.reason === 'reentry') {
    return `Waiting for re-entry to finish (week ${t.pending.week} of ${t.pending.totalWeeks})`;
  }
  return null;
}
