import { describe, expect, it } from 'vitest';
import { editSetBody, setDistanceMiles } from './edit-set-body';

const set = (over = {}) => ({ id: 1, reps: 31, weightKg: null, rpe: null, durationSeconds: 1860, distanceMeters: 4200, resistance: 4, ...over });

describe('history edit: set save body', () => {
  it('sends the edited values with no clear flag when the distance was not emptied', () => {
    expect(editSetBody(set())).toEqual({ reps: 31, weightKg: null, rpe: null, durationSeconds: 1860, distanceMeters: 4200, resistance: 4 });
  });

  // The server ignores a null distance on an Apple-measured set (it is usually a
  // stale blank from the log page). Emptying the box here is deliberate.
  it('emptying the distance box sends an explicit clear', () => {
    const s = set();
    setDistanceMiles(s, '');
    expect(s.distanceMeters).toBeNull();
    expect(editSetBody(s)).toMatchObject({ distanceMeters: null, clearDistance: true });
  });

  it('typing a distance again withdraws the clear', () => {
    const s = set();
    setDistanceMiles(s, '');
    setDistanceMiles(s, '2.5');
    expect(s.distanceMeters).toBe(4023);
    expect(editSetBody(s).clearDistance).toBeUndefined();
  });

  it('a set that never had a distance does not send a clear', () => {
    const s = set({ distanceMeters: null });
    expect(editSetBody(s).clearDistance).toBeUndefined();
  });
});
