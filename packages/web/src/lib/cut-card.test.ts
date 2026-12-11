import { describe, it, expect } from 'vitest';
import type { MaintenanceEstimate, LeanoutStatus } from 'fitlocal-shared';
import { cardTitle, paceLabelFor, paceGoalHint, runsLine, intakeBlock, cutBannerText, weeklyRateLb } from './cut-card';

type Partial3 = Pick<LeanoutStatus, 'goal' | 'mode' | 'runsThisWeek'>;
const cutOn: Partial3 = { goal: 'cut', mode: { mode: 'leanout', goal: 'cut', pending: null }, runsThisWeek: 2 };
const cutPending: Partial3 = {
  goal: 'cut', runsThisWeek: 0,
  mode: { mode: 'normal', goal: 'cut', pending: { reason: 'starts_later', startDate: '2026-12-10' } },
};
const leanout: Partial3 = { goal: 'leanout', mode: { mode: 'leanout', goal: 'leanout', pending: null }, runsThisWeek: null };

const estimate = (over: Partial<MaintenanceEstimate> = {}): MaintenanceEstimate => ({
  windowDays: 28, loggedDays: 25, avgLoggedCalories: 2400, weightChangeLb: 0.4,
  estimatedMaintenance: 2500, suggestedTargetCalories: 1900, reason: null, ...over,
});

describe('cardTitle / pace wording', () => {
  it('Cut for a cut goal, Lean-out otherwise', () => {
    expect(cardTitle('cut')).toBe('Cut');
    expect(cardTitle('leanout')).toBe('Lean-out');
    expect(cardTitle(null)).toBe('Lean-out');
  });

  it('cut: too_slow says to aim for 1-1.5 lb a week', () => {
    expect(paceLabelFor('cut', 'too_slow').label).toBe('Too slow, aim for 1-1.5 lb a week');
    expect(paceGoalHint('cut')).toBe('goal 1-1.5 lb/wk');
  });

  it('lean-out wording is unchanged', () => {
    expect(paceLabelFor('leanout', 'too_slow').label).toBe('Weight flat');
    expect(paceLabelFor(null, 'too_slow').label).toBe('Weight flat');
    expect(paceGoalHint('leanout')).toBe('goal −0.5 to −1%/wk');
    // Other paces share wording across goals.
    expect(paceLabelFor('cut', 'on_track').label).toBe('On pace');
    expect(paceLabelFor('cut', 'too_fast').label).toBe('Losing too fast');
  });
});

describe('weeklyRateLb', () => {
  it('turns the % rate into lb a week at the latest weight', () => {
    // 90 kg (198.4 lb) losing 0.8% a week = 0.72 kg = 1.6 lb
    expect(weeklyRateLb({ latestKg: 90, weeklyRatePct: -0.8 })).toBe(-1.6);
    expect(weeklyRateLb({ latestKg: 90, weeklyRatePct: 0.3 })).toBe(0.6);
  });
  it('uses the API value when present, even when the % rate would say otherwise', () => {
    expect(weeklyRateLb({ latestKg: 90, weeklyRatePct: -0.8, weeklyRateLb: -1.2 })).toBe(-1.2);
    expect(weeklyRateLb({ latestKg: null, weeklyRatePct: null, weeklyRateLb: -1.2 })).toBe(-1.2);
    expect(weeklyRateLb({ latestKg: 90, weeklyRatePct: -0.8, weeklyRateLb: 0 })).toBe(0);
  });
  it('falls back to the % rate when the API value is null or missing', () => {
    expect(weeklyRateLb({ latestKg: 90, weeklyRatePct: -0.8, weeklyRateLb: null })).toBe(-1.6);
  });
  it('null when either input is missing; never -0', () => {
    expect(weeklyRateLb({ latestKg: null, weeklyRatePct: -0.8 })).toBeNull();
    expect(weeklyRateLb({ latestKg: 90, weeklyRatePct: null })).toBeNull();
    expect(Object.is(weeklyRateLb({ latestKg: 90, weeklyRatePct: -0.01 }), 0)).toBe(true);
  });
});

describe('runsLine', () => {
  it('cut, on: Runs this week: N of 3', () => {
    expect(runsLine(cutOn)).toBe('Runs this week: 2 of 3');
  });
  it('hidden for lean-out, for a pending cut, and when the API sent no count', () => {
    expect(runsLine(leanout)).toBeNull();
    expect(runsLine(cutPending)).toBeNull();
    expect(runsLine({ ...cutOn, runsThisWeek: null })).toBeNull();
  });
});

describe('intakeBlock', () => {
  it('trustworthy: real maintenance, suggested target, and the current target', () => {
    const b = intakeBlock(estimate(), 2000);
    expect(b.headline).toBe('Real maintenance ≈ 2,500 kcal. Suggested target: 1,900 kcal');
    expect(b.detail).toBe('Current target: 2,000 kcal');
  });

  it('trustworthy, no current target set', () => {
    expect(intakeBlock(estimate(), null).detail).toBe('No target set yet');
  });

  it('not enough logged days: log every meal for 3 weeks, with the count of 21', () => {
    const b = intakeBlock(estimate({
      loggedDays: 15, estimatedMaintenance: null, suggestedTargetCalories: null, reason: 'not_enough_logged_days',
    }), 2000);
    expect(b.headline).toBe('Log every meal for 3 weeks to get your real maintenance (15 of 21 days logged)');
    expect(b.detail).toBeNull();
    expect(b.headline).not.toMatch(/\d,\d{3} kcal/);
  });

  it('not enough weigh-ins: says so in plain words, no numbers', () => {
    const b = intakeBlock(estimate({
      estimatedMaintenance: null, suggestedTargetCalories: null, reason: 'not_enough_weigh_ins',
    }), 2000);
    expect(b.headline).toBe('Need at least 2 weigh-ins in the first 7 days and 2 in the last 7 days of the past 4 weeks to get your real maintenance');
    expect(b.detail).toBeNull();
  });
});

describe('cutBannerText (generate page)', () => {
  it('cut: lifts stay heavy, runs this week N of 3', () => {
    expect(cutBannerText({ runsThisWeek: 1, runsTarget: 3 })).toBe('Cut: lifts stay heavy. Runs this week: 1 of 3');
  });
  it('null for lean-out (no run fields)', () => {
    expect(cutBannerText({})).toBeNull();
    expect(cutBannerText({ runsThisWeek: 1 })).toBeNull();
  });
});
