import { describe, it, expect } from 'vitest';
import type { TrainingModeStatus } from 'fitlocal-shared';
import { choiceFromGoal, goalModePayload, goalModeStatusText, GOAL_CHOICES } from './goal-mode';

describe('goal mode choice', () => {
  it('offers Off / Lean-out / Cut in that order', () => {
    expect(GOAL_CHOICES.map(c => c.label)).toEqual(['Off', 'Lean-out', 'Cut']);
  });

  it('reads the saved goal into a choice', () => {
    expect(choiceFromGoal(null)).toBe('off');
    expect(choiceFromGoal(undefined)).toBe('off');
    expect(choiceFromGoal('leanout')).toBe('leanout');
    expect(choiceFromGoal('cut')).toBe('cut');
  });

  it('save payload: goalMode null | leanout | cut, start date only when on', () => {
    expect(goalModePayload('off', '2026-12-10')).toEqual({ goalMode: null, goalModeStartDate: null });
    expect(goalModePayload('leanout', '')).toEqual({ goalMode: 'leanout', goalModeStartDate: null });
    expect(goalModePayload('leanout', '2026-12-10')).toEqual({ goalMode: 'leanout', goalModeStartDate: '2026-12-10' });
    expect(goalModePayload('cut', '2026-12-10')).toEqual({ goalMode: 'cut', goalModeStartDate: '2026-12-10' });
    expect(goalModePayload('cut', '')).toEqual({ goalMode: 'cut', goalModeStartDate: null });
  });
});

describe('goalModeStatusText', () => {
  const on: TrainingModeStatus = { mode: 'leanout', goal: 'cut', pending: null };
  const later: TrainingModeStatus = { mode: 'normal', goal: 'cut', pending: { reason: 'starts_later', startDate: '2026-12-10' } };
  const reentry: TrainingModeStatus = { mode: 'normal', goal: 'leanout', pending: { reason: 'reentry', week: 2, totalWeeks: 4 } };

  it('no text when off or not loaded', () => {
    expect(goalModeStatusText(null, on)).toBeNull();
    expect(goalModeStatusText('cut', null)).toBeNull();
  });

  it('On now / Starts <date> / After re-entry, for both modes', () => {
    expect(goalModeStatusText('cut', on)).toBe('On now');
    expect(goalModeStatusText('leanout', { ...on, goal: 'leanout' })).toBe('On now');
    expect(goalModeStatusText('cut', later)).toMatch(/^Starts .*10/);
    expect(goalModeStatusText('leanout', reentry)).toBe('Waiting for re-entry to finish (week 2 of 4)');
  });

  it('no text when the training mode disagrees with the saved goal (stale cache)', () => {
    expect(goalModeStatusText('cut', { mode: 'normal', goal: null, pending: null })).toBeNull();
  });
});
