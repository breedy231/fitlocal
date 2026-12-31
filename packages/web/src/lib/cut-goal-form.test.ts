import { describe, it, expect } from 'vitest';
import type { UserGoals } from 'fitlocal-shared';
import { cutGoalsError, cutFormFrom, cutGoalsPatch, cutPatchFromStart } from './cut-goal-form';

const empty = { maintenance: '', targetCal: '', protein: '', weightLbs: '' };

describe('cutGoalsError', () => {
  it('accepts all empty fields', () => {
    expect(cutGoalsError(empty)).toBeNull();
  });

  it('accepts normal values', () => {
    expect(
      cutGoalsError({ maintenance: '2200', targetCal: '1800', protein: '180', weightLbs: '175' }),
    ).toBeNull();
  });

  it.each([
    ['maintenance', 'Maintenance'],
    ['protein', 'Protein Target'],
  ] as const)('rejects a negative %s and names the field', (key, label) => {
    expect(cutGoalsError({ ...empty, [key]: '-1' })).toBe(`${label} must be 0 or more.`);
  });

  it.each(['-1', '0', 'abc'])('rejects Daily Target %s with the 1-or-more message', (bad) => {
    expect(cutGoalsError({ ...empty, targetCal: bad })).toBe('Daily Target must be 1 or more.');
  });

  it.each(['-1', '0', '-0.5', 'abc'])('rejects Goal Weight %s with the more-than-0 message', (bad) => {
    expect(cutGoalsError({ ...empty, weightLbs: bad })).toBe('Goal Weight must be more than 0.');
  });

  it('accepts the smallest real Daily Target and a fractional Goal Weight', () => {
    expect(cutGoalsError({ ...empty, targetCal: '1', weightLbs: '0.5' })).toBeNull();
  });

  it('rejects all zeros with the Daily Target message', () => {
    expect(cutGoalsError({ maintenance: '0', targetCal: '0', protein: '0', weightLbs: '0' })).toBe(
      'Daily Target must be 1 or more.',
    );
  });

  it('still accepts 0 for maintenance and protein alone', () => {
    expect(cutGoalsError({ ...empty, maintenance: '0', protein: '0' })).toBeNull();
  });

  it('reports the first bad field in card order', () => {
    expect(cutGoalsError({ maintenance: '2200', targetCal: '-5', protein: '-5', weightLbs: 'x' })).toBe(
      'Daily Target must be 1 or more.',
    );
    expect(cutGoalsError({ maintenance: '2200', targetCal: '1800', protein: '-5', weightLbs: '0' })).toBe(
      'Protein Target must be 0 or more.',
    );
  });
});

// Made-up numbers, not real data.
const goals = (over: Partial<UserGoals> = {}): UserGoals => ({
  maintenanceCalories: null, targetCalories: null, targetProteinG: null, targetWeightKg: null,
  cutStartDate: null, cutEndDate: null, goalMode: null, goalModeStartDate: null, ...over,
});
const full = goals({
  maintenanceCalories: 2400, targetCalories: 1900, targetProteinG: 170, targetWeightKg: 70.5,
  cutStartDate: '2026-12-01', cutEndDate: '2027-02-23',
});

describe('cutFormFrom', () => {
  it('gives empty text for null goals and for no goals at all', () => {
    const blank = { maintenance: '', targetCal: '', protein: '', weightLbs: '', startDate: '', endDate: '' };
    expect(cutFormFrom(goals())).toEqual(blank);
    expect(cutFormFrom(null)).toEqual(blank);
  });

  it('shows the goal weight in whole pounds and the rest as stored', () => {
    expect(cutFormFrom(full)).toEqual({
      maintenance: '2400', targetCal: '1900', protein: '170', weightLbs: '155',
      startDate: '2026-12-01', endDate: '2027-02-23',
    });
  });

  it('keeps a stored date in a wrong format as it is', () => {
    expect(cutFormFrom(goals({ cutStartDate: '2099-1-5' })).startDate).toBe('2099-1-5');
  });
});

describe('cutGoalsPatch', () => {
  it('is empty when nothing changed, including a goal weight that is not whole pounds', () => {
    expect(cutGoalsPatch(cutFormFrom(full), full)).toEqual({});
  });

  it('sends only the changed field', () => {
    expect(cutGoalsPatch({ ...cutFormFrom(full), protein: '180.5' }, full)).toEqual({ targetProteinG: 180.5 });
    expect(cutGoalsPatch({ ...cutFormFrom(full), maintenance: '2500' }, full)).toEqual({ maintenanceCalories: 2500 });
    expect(cutGoalsPatch({ ...cutFormFrom(full), targetCal: '1800' }, full)).toEqual({ targetCalories: 1800 });
  });

  it('converts a changed goal weight from pounds to kilograms', () => {
    const patch = cutGoalsPatch({ ...cutFormFrom(full), weightLbs: '160' }, full);
    expect(Object.keys(patch)).toEqual(['targetWeightKg']);
    expect(patch.targetWeightKg).toBeCloseTo(160 / 2.20462, 10);
  });

  it('sends null for an emptied field', () => {
    expect(cutGoalsPatch({ ...cutFormFrom(full), targetCal: '', endDate: '' }, full)).toEqual({
      targetCalories: null,
      cutEndDate: null,
    });
  });

  it('sends a typed value into a field that was empty', () => {
    expect(cutGoalsPatch({ ...cutFormFrom(goals()), startDate: '2026-12-28' }, goals())).toEqual({
      cutStartDate: '2026-12-28',
    });
  });

  it('leaves a malformed stored date out unless it is changed', () => {
    const bad = goals({ cutStartDate: '2099-1-5', targetCalories: 1900 });
    expect(cutGoalsPatch({ ...cutFormFrom(bad), targetCal: '1800' }, bad)).toEqual({ targetCalories: 1800 });
    expect(cutGoalsPatch({ ...cutFormFrom(bad), startDate: '' }, bad)).toEqual({ cutStartDate: null });
  });

  it('treats whitespace-only text as empty', () => {
    expect(cutGoalsPatch({ ...cutFormFrom(full), protein: '  ' }, full)).toEqual({ targetProteinG: null });
  });
});

describe('cutPatchFromStart', () => {
  it('compares with the text the form started from, not with any goals', () => {
    const start = { ...cutFormFrom(full), weightLbs: '160.4' };
    expect(cutPatchFromStart(start, start)).toEqual({});
    expect(cutPatchFromStart({ ...start, weightLbs: '161' }, start)).toHaveProperty('targetWeightKg');
  });
});
