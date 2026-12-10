import { describe, it, expect } from 'vitest';
import { relatedPrefixes } from './api-cache.svelte';

// The home card's /leanout-status reads sets, health rows and goals, so a write
// to any of them must clear it (spec 29).
describe('relatedPrefixes and /leanout-status', () => {
  it.each(['/sets', '/sets/12', '/workouts', '/workout-exercises/3', '/health/sync', '/goals'])(
    'a write to %s clears /leanout-status',
    (path) => {
      expect(relatedPrefixes(path)).toContain('/leanout-status');
    },
  );

  it('unrelated writes leave it alone', () => {
    expect(relatedPrefixes('/exercises')).not.toContain('/leanout-status');
    expect(relatedPrefixes('/programs/active')).not.toContain('/leanout-status');
  });
});
