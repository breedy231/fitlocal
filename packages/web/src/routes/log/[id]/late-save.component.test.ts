// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/svelte';
import type { LogWorkout } from '$lib/workout/log-types';
import { writeWarmupDoneAt } from '$lib/workout/session-state';
import LogPage from './+page.svelte';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  page: { params: { id: '3' } as Record<string, string>, url: new URL('http://localhost/log/3') },
}));
vi.mock('$lib/api', () => ({ api: mocks.api, OfflineError: class OfflineError extends Error {} }));
vi.mock('$lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$app/state', () => ({ page: mocks.page }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

// Made-up numbers, not real data.
const workout = (): LogWorkout => ({
  id: 3,
  date: '2026-01-05',
  exercises: [
    {
      id: 31, workoutId: 3, exerciseId: 1, displayOrder: 0, restSeconds: 60,
      exercise: { id: 1, name: 'Barbell Row', primaryMuscles: ['back'] },
      sets: [
        { id: 311, workoutExerciseId: 31, setNumber: 1, reps: 8, weightKg: 40, completed: false },
        { id: 312, workoutExerciseId: 31, setNumber: 2, reps: 8, weightKg: 40, completed: false },
      ],
    },
  ],
}) as unknown as LogWorkout;

const cacheKeys = () => Object.keys(localStorage).filter((k) => /^fitlocal-workout-(\d+|undefined)$/.test(k)).sort();

beforeEach(() => {
  localStorage.clear();
  mocks.page.params = { id: '3' };
  writeWarmupDoneAt('3', Date.now()); // already under way: no warm-up screen
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('log page: a set save that ends after the page was left', () => {
  it.each([
    ['a page without an id', {}],
    ['another page with an id', { id: '7' }],
  ])('keeps the workout under its own id (%s)', async (_name, nextParams) => {
    let finishPatch: (value: unknown) => void = () => {};
    mocks.api.mockImplementation((path: string, init?: RequestInit) => {
      if (path === '/workouts/3' && !init) return Promise.resolve(workout());
      if (path === '/sets/311' && init?.method === 'PATCH') return new Promise((resolve) => { finishPatch = resolve; });
      return Promise.resolve([]);
    });
    const view = render(LogPage);
    const ticks = await vi.waitFor(() => {
      const found = screen.getAllByRole('button', { name: 'Mark set complete' });
      expect(found).toHaveLength(2);
      return found;
    });

    vi.useFakeTimers();
    await fireEvent.click(ticks[0]);
    expect(mocks.api).toHaveBeenCalledWith('/sets/311', expect.objectContaining({ method: 'PATCH' }));

    view.unmount();
    mocks.page.params = nextParams;
    finishPatch({});
    await vi.advanceTimersByTimeAsync(1000);

    expect(cacheKeys()).toEqual(['fitlocal-workout-3']);
    const cached = JSON.parse(localStorage.getItem('fitlocal-workout-3')!);
    expect(cached.workout.id).toBe(3);
    expect(cached.dirty).toEqual({});
  });
});
