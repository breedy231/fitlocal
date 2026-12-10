import { describe, it, expect } from 'vitest';
import { resolveTrainingMode, type GoalModeRow } from './training-mode.js';

const none: GoalModeRow = { goal_mode: null, goal_mode_start_date: null, cut_start_date: null, cut_end_date: null };
const cut = { cut_start_date: '2026-12-01', cut_end_date: '2027-02-28' };

describe('resolveTrainingMode', () => {
  it('normal with no goals row or no mode', () => {
    expect(resolveTrainingMode(null, '2026-12-15', null)).toEqual({ mode: 'normal', goal: null, pending: null });
    expect(resolveTrainingMode(none, '2026-12-15', null)).toEqual({ mode: 'normal', goal: null, pending: null });
  });

  it('an unknown goal_mode string is ignored', () => {
    expect(resolveTrainingMode({ ...none, goal_mode: 'bulk' }, '2026-12-15', null))
      .toEqual({ mode: 'normal', goal: null, pending: null });
  });

  it('legacy cut window still works when no goal mode is set', () => {
    expect(resolveTrainingMode({ ...none, ...cut }, '2026-12-15', null))
      .toEqual({ mode: 'cut', goal: null, pending: null });
    expect(resolveTrainingMode({ ...none, ...cut }, '2027-03-01', null).mode).toBe('normal');
  });

  it('lean-out with no start date is on now', () => {
    expect(resolveTrainingMode({ ...none, goal_mode: 'leanout' }, '2026-12-15', null))
      .toEqual({ mode: 'leanout', goal: 'leanout', pending: null });
  });

  it('lean-out waits for its start date, and turns on that day', () => {
    const g = { ...none, goal_mode: 'leanout', goal_mode_start_date: '2026-12-10' };
    expect(resolveTrainingMode(g, '2026-12-09', null))
      .toEqual({ mode: 'normal', goal: 'leanout', pending: { reason: 'starts_later', startDate: '2026-12-10' } });
    expect(resolveTrainingMode(g, '2026-12-10', null).mode).toBe('leanout');
  });

  it('re-entry wins over lean-out, and over cut dates while lean-out is set', () => {
    const g = { ...none, ...cut, goal_mode: 'leanout' };
    expect(resolveTrainingMode(g, '2026-12-15', { week: 4, totalWeeks: 4 }))
      .toEqual({ mode: 'normal', goal: 'leanout', pending: { reason: 'reentry', week: 4, totalWeeks: 4 } });
  });

  it('lean-out takes precedence over a cut window once it is on', () => {
    expect(resolveTrainingMode({ ...none, ...cut, goal_mode: 'leanout' }, '2026-12-15', null).mode).toBe('leanout');
  });
});

// Goal 'cut' (spec 26) trains exactly like lean-out; only the goal differs.
describe('resolveTrainingMode: goal cut', () => {
  const goalCut = { ...none, goal_mode: 'cut' };

  it('no start date, no re-entry: trains as lean-out, goal is cut', () => {
    expect(resolveTrainingMode(goalCut, '2026-12-15', null))
      .toEqual({ mode: 'leanout', goal: 'cut', pending: null });
  });

  it('start date tomorrow: normal until then, pending starts_later', () => {
    const g = { ...goalCut, goal_mode_start_date: '2026-12-10' };
    expect(resolveTrainingMode(g, '2026-12-09', null))
      .toEqual({ mode: 'normal', goal: 'cut', pending: { reason: 'starts_later', startDate: '2026-12-10' } });
    expect(resolveTrainingMode(g, '2026-12-10', null))
      .toEqual({ mode: 'leanout', goal: 'cut', pending: null });
  });

  it('start date tomorrow falls back to the legacy cut window when one is active', () => {
    const g = { ...goalCut, ...cut, goal_mode_start_date: '2026-12-10' };
    expect(resolveTrainingMode(g, '2026-12-09', null))
      .toEqual({ mode: 'cut', goal: 'cut', pending: { reason: 'starts_later', startDate: '2026-12-10' } });
  });

  it('re-entry wins: normal, goal still cut, pending reentry', () => {
    expect(resolveTrainingMode(goalCut, '2026-12-15', { week: 2, totalWeeks: 4 }))
      .toEqual({ mode: 'normal', goal: 'cut', pending: { reason: 'reentry', week: 2, totalWeeks: 4 } });
  });

  it('wins over a legacy cut window once on', () => {
    expect(resolveTrainingMode({ ...goalCut, ...cut }, '2026-12-15', null))
      .toEqual({ mode: 'leanout', goal: 'cut', pending: null });
  });
});
