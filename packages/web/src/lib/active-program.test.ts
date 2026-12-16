import { describe, it, expect } from 'vitest';
import type { ActiveProgram } from 'fitlocal-shared';
import { readyProgram } from './active-program';

const base = { program: { id: 1, name: 'Made Up' }, dayIndex: 0, totalDays: 1, cardio: null };
const day = { id: 7, programId: 1, name: 'Day 1', dayOrder: 0, musclesFocus: null, exercises: [] } as unknown as NonNullable<ActiveProgram['day']>;

describe('readyProgram', () => {
  it('is null for null and undefined', () => {
    expect(readyProgram(null)).toBeNull();
    expect(readyProgram(undefined)).toBeNull();
  });

  it('returns the program when it has a day', () => {
    const p: ActiveProgram = { ...base, day };
    expect(readyProgram(p)).toBe(p);
  });

  it('is null for a program with day: null', () => {
    expect(readyProgram({ ...base, totalDays: 0, day: null })).toBeNull();
  });
});
