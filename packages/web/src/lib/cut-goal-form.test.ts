import { describe, it, expect } from 'vitest';
import { cutGoalsError } from './cut-goal-form';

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
    ['targetCal', 'Daily Target'],
    ['protein', 'Protein Target'],
    ['weightLbs', 'Goal Weight'],
  ] as const)('rejects a negative %s and names the field', (key, label) => {
    expect(cutGoalsError({ ...empty, [key]: '-1' })).toBe(`${label} must be 0 or more.`);
  });

  it('rejects non-numeric text', () => {
    expect(cutGoalsError({ ...empty, targetCal: 'abc' })).toBe('Daily Target must be 0 or more.');
  });

  it('accepts 0', () => {
    expect(cutGoalsError({ maintenance: '0', targetCal: '0', protein: '0', weightLbs: '0' })).toBeNull();
  });

  it('reports the first bad field in card order', () => {
    expect(cutGoalsError({ maintenance: '2200', targetCal: '-5', protein: '-5', weightLbs: 'x' })).toBe(
      'Daily Target must be 0 or more.',
    );
  });
});
