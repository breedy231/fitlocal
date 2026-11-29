import { describe, it, expect } from 'vitest';
import { resolveTrainingMode, type GoalModeRow } from './training-mode.js';

const none: GoalModeRow = { goal_mode: null, goal_mode_start_date: null, cut_start_date: null, cut_end_date: null };
const cut = { cut_start_date: '2026-12-01', cut_end_date: '2027-02-28' };

describe('resolveTrainingMode', () => {
  it('normal with no goals row or no mode', () => {
    expect(resolveTrainingMode(null, '2026-12-15', null)).toEqual({ mode: 'normal', pending: null });
    expect(resolveTrainingMode(none, '2026-12-15', null)).toEqual({ mode: 'normal', pending: null });
  });

  it('legacy cut window still works when no goal mode is set', () => {
    expect(resolveTrainingMode({ ...none, ...cut }, '2026-12-15', null).mode).toBe('cut');
    expect(resolveTrainingMode({ ...none, ...cut }, '2027-03-01', null).mode).toBe('normal');
  });

  it('lean-out with no start date is on now', () => {
    expect(resolveTrainingMode({ ...none, goal_mode: 'leanout' }, '2026-12-15', null))
      .toEqual({ mode: 'leanout', pending: null });
  });

  it('lean-out waits for its start date, and turns on that day', () => {
    const g = { ...none, goal_mode: 'leanout', goal_mode_start_date: '2026-12-10' };
    expect(resolveTrainingMode(g, '2026-12-09', null))
      .toEqual({ mode: 'normal', pending: { reason: 'starts_later', startDate: '2026-12-10' } });
    expect(resolveTrainingMode(g, '2026-12-10', null).mode).toBe('leanout');
  });

  it('re-entry wins over lean-out, and over cut dates while lean-out is set', () => {
    const g = { ...none, ...cut, goal_mode: 'leanout' };
    expect(resolveTrainingMode(g, '2026-12-15', { week: 4, totalWeeks: 4 }))
      .toEqual({ mode: 'normal', pending: { reason: 'reentry', week: 4, totalWeeks: 4 } });
  });

  it('lean-out takes precedence over a cut window once it is on', () => {
    expect(resolveTrainingMode({ ...none, ...cut, goal_mode: 'leanout' }, '2026-12-15', null).mode).toBe('leanout');
  });
});
