import { describe, expect, it } from 'vitest';
import { isMobilityExercise, splitMobility } from './mobility-groups';

const ex = (id: number, name?: string) => ({ id, exercise: name ? { name } : undefined });

describe('splitMobility', () => {
  it('splits mobility moves from the working lifts and keeps each side in its original order', () => {
    const list = [
      ex(1, 'Wall Slide Stretch'),
      ex(2, 'Shoulder Squeeze'),
      ex(3, 'Forward Arm Circle'),
      ex(4, 'Dumbbell Row'),
      ex(5, 'Foam Roll Upper Back'),
      ex(6, 'Lat Pulldown'),
    ];
    const { mobility, working } = splitMobility(list);
    expect(mobility.map((e) => e.id)).toEqual([1, 2, 3, 5]);
    expect(working.map((e) => e.id)).toEqual([4, 6]);
  });

  it('a workout with no mobility moves is all working, unchanged', () => {
    const list = [ex(1, 'Bench Press'), ex(2, 'Row')];
    const { mobility, working } = splitMobility(list);
    expect(mobility).toEqual([]);
    expect(working).toEqual(list);
  });

  it('a workout of only mobility moves has no working list', () => {
    const { mobility, working } = splitMobility([ex(1, 'Cat Cow'), ex(2, 'Child\'s Pose')]);
    expect(mobility).toHaveLength(2);
    expect(working).toEqual([]);
  });

  it('an exercise with no name counts as working, and loaded look-alikes stay lifts', () => {
    expect(isMobilityExercise(ex(1))).toBe(false);
    expect(isMobilityExercise(ex(2, 'Weighted Wall Sit'))).toBe(false);
    expect(isMobilityExercise(ex(3, 'Dumbbell Shoulder Press'))).toBe(false);
  });

  it('does not mutate its input', () => {
    const list = [ex(1, 'Foam Roll Lats'), ex(2, 'Row')];
    const copy = [...list];
    splitMobility(list);
    expect(list).toEqual(copy);
  });
});
