// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SetRow, { type WorkoutSet } from './SetRow.svelte';
import { kgToLbs, lbsToKg } from './weight-units';

afterEach(cleanup);

function renderRow(lastSet: { reps: number; weightKg: number }) {
  render(SetRow, {
    set: { id: 1, reps: 10, weightKg: 0, completed: false } as WorkoutSet,
    index: 0,
    mode: 'strength',
    lastPerformance: { date: '2026-01-01', sets: [lastSet] } as never,
    kgToLbs,
    updateWeightLbs: vi.fn(),
    adjustReps: vi.fn(),
    adjustWeightLbs: vi.fn(),
    onToggleComplete: vi.fn(),
  });
  return screen.getByTestId('last-session');
}

describe('SetRow last-session note', () => {
  it('puts the reps on their own line under the weight', () => {
    const lines = [...renderRow({ reps: 8, weightKg: lbsToKg(137.5) }).children];
    expect(lines.map((l) => l.textContent)).toEqual(['137.5', '×8']);
  });

  it('keeps the minus sign on an assisted lift', () => {
    const lines = [...renderRow({ reps: 10, weightKg: lbsToKg(-37.5) }).children];
    expect(lines.map((l) => l.textContent)).toEqual(['-37.5', '×10']);
  });

  it('shows only the reps when no weight was used', () => {
    expect(renderRow({ reps: 12, weightKg: 0 }).textContent?.trim()).toBe('12');
  });
});
