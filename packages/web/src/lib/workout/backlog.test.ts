import { describe, it, expect } from 'vitest';
import { buildBacklogRequest, newBacklogKey } from './backlog';

describe('newBacklogKey', () => {
  it('fits the server schema (8-64 chars of [A-Za-z0-9_-]) and is different each time', () => {
    const a = newBacklogKey();
    const b = newBacklogKey();
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(b).not.toBe(a);
  });

  it('still produces a valid key without crypto.randomUUID (plain-http dev host)', () => {
    const original = globalThis.crypto.randomUUID;
    // @ts-expect-error simulate an insecure context
    globalThis.crypto.randomUUID = undefined;
    try {
      expect(newBacklogKey()).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    } finally {
      globalThis.crypto.randomUUID = original;
    }
  });
});

describe('buildBacklogRequest', () => {
  it('sends the whole workout in one body, converting lbs to kg at the boundary', () => {
    const body = buildBacklogRequest('2026-01-10', 'key-12345678', [
      { exerciseId: 7, sets: [{ reps: 5, weightLbs: 220.462 }, { reps: 8, weightLbs: 0 }] },
      { exerciseId: 9, sets: [{ reps: 12, weightLbs: 45 }] },
    ]);
    expect(body.date).toBe('2026-01-10');
    expect(body.clientKey).toBe('key-12345678');
    expect(body.exercises.map((e) => e.exerciseId)).toEqual([7, 9]);
    expect(body.exercises[0].sets[0].reps).toBe(5);
    expect(body.exercises[0].sets[0].weightKg).toBeCloseTo(100, 3);
    expect(body.exercises[0].sets[1]).toEqual({ reps: 8, weightKg: 0 });
    expect(body.exercises[1].sets[0].weightKg).toBeCloseTo(20.412, 2);
  });

  it('a cleared or bad number input becomes 0, never NaN or a negative', () => {
    const body = buildBacklogRequest('2026-01-10', 'key-12345678', [
      { exerciseId: 1, sets: [{ reps: null, weightLbs: null }, { reps: -3, weightLbs: -10 }, { reps: 7.6, weightLbs: Number.NaN }] },
    ]);
    expect(body.exercises[0].sets).toEqual([
      { reps: 0, weightKg: 0 },
      { reps: 0, weightKg: 0 },
      { reps: 8, weightKg: 0 },
    ]);
  });

  it('the same form and key build the same body, so a retry is byte-identical', () => {
    const form = [{ exerciseId: 1, sets: [{ reps: 5, weightLbs: 100 }] }];
    expect(JSON.stringify(buildBacklogRequest('2026-01-10', 'key-12345678', form)))
      .toBe(JSON.stringify(buildBacklogRequest('2026-01-10', 'key-12345678', form)));
  });
});
