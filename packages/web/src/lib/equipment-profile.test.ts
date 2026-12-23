import { describe, it, expect } from 'vitest';
import { pickProfileId } from './equipment-profile';

describe('pickProfileId', () => {
  const profiles = [{ id: 3 }, { id: 7 }, { id: 9 }];

  it('returns the stored id when that profile exists', () => {
    expect(pickProfileId(profiles, 7)).toBe(7);
  });

  it('returns the first profile id when the stored id was deleted', () => {
    expect(pickProfileId(profiles, 2)).toBe(3);
  });

  it('returns the first profile id when nothing is stored (0)', () => {
    expect(pickProfileId(profiles, 0)).toBe(3);
  });

  it('returns 0 for an empty list, not the dead stored id', () => {
    expect(pickProfileId([], 5)).toBe(0);
    expect(pickProfileId([], 0)).toBe(0);
  });
});
