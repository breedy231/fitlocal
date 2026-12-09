import { describe, expect, it } from 'vitest';
import { recentWorkouts } from './recent-workouts';

const w = (id: number, date: string) => ({ id, date });

describe('recentWorkouts', () => {
  // GET /workouts returns newest first. The Log tab used to reverse that list
  // and take 5, which showed the five OLDEST workouts.
  it('keeps the 5 newest of a newest-first list, newest on top', () => {
    const list = [w(8, '2026-03-08'), w(7, '2026-03-07'), w(6, '2026-03-06'), w(5, '2026-03-05'), w(4, '2026-03-04'), w(3, '2026-03-03'), w(2, '2026-03-02'), w(1, '2026-03-01')];
    expect(recentWorkouts(list).map((x) => x.id)).toEqual([8, 7, 6, 5, 4]);
  });

  it('does not depend on the order it is given', () => {
    const list = [w(1, '2026-03-01'), w(3, '2026-03-03'), w(2, '2026-03-02')];
    expect(recentWorkouts(list, 2).map((x) => x.id)).toEqual([3, 2]);
  });

  it('breaks a same-day tie by the later-created workout', () => {
    expect(recentWorkouts([w(1, '2026-03-01'), w(2, '2026-03-01')]).map((x) => x.id)).toEqual([2, 1]);
  });

  it('does not mutate its input and tolerates missing data', () => {
    const list = [w(1, '2026-03-01'), w(2, '2026-03-02')];
    recentWorkouts(list);
    expect(list.map((x) => x.id)).toEqual([1, 2]);
    expect(recentWorkouts(null)).toEqual([]);
  });
});
