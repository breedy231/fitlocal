import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { setVolumeSql, setVolumeKg } from './volume.js';

describe('setVolumeSql', () => {
  const db = new Database(':memory:');
  const q = db.prepare(
    `SELECT ${setVolumeSql('s')} AS v FROM (SELECT ? AS reps, ? AS weight_kg, ? AS multiplier) s`,
  );
  const get = (reps: number | null, kg: number | null, mult: number | null) =>
    (q.get(reps, kg, mult) as { v: number | null }).v;

  it('counts a positive weight as reps x weight x multiplier', () => {
    expect(get(5, 100, 1)).toBe(500);
  });
  it('counts a zero weight as 0', () => {
    expect(get(5, 0, 1)).toBe(0);
  });
  it('counts an assisted (negative) weight as 0, never negative', () => {
    expect(get(5, -9, 1)).toBe(0);
  });
  it('NULL multiplier on a counted set gives NULL (SUM ignores it), as before', () => {
    expect(get(5, 100, null)).toBeNull();
  });
  it('NULL reps on a counted set gives NULL', () => {
    expect(get(null, 100, 1)).toBeNull();
  });
  it('defaults the alias to s and accepts another', () => {
    expect(setVolumeSql()).toBe(setVolumeSql('s'));
    expect(setVolumeSql('x')).toContain('x.weight_kg');
  });
  it('throws on a bad alias', () => {
    expect(() => setVolumeSql('s; DROP TABLE sets')).toThrow('bad SQL alias');
    expect(() => setVolumeSql('')).toThrow();
  });

});

describe('setVolumeKg', () => {
  it('agrees with setVolumeSql on non-NULL inputs', () => {
    const db = new Database(':memory:');
    const q = db.prepare(
      `SELECT ${setVolumeSql('s')} AS v FROM (SELECT ? AS reps, ? AS weight_kg, ? AS multiplier) s`,
    );
    for (const [reps, kg, mult] of [[5, 100, 1], [5, 0, 1], [5, -9, 1], [8, 62.5, 1.5], [3, -18, 2]] as const) {
      expect(setVolumeKg(reps, kg, mult)).toBe((q.get(reps, kg, mult) as { v: number }).v);
    }
    db.close();
  });
  it('is 0 for zero, negative or NULL weight', () => {
    expect(setVolumeKg(5, 0, 1)).toBe(0);
    expect(setVolumeKg(5, -9, 1)).toBe(0);
    expect(setVolumeKg(5, null, 1)).toBe(0);
  });
  it('treats NULL reps as 0 and a NULL multiplier as 1', () => {
    expect(setVolumeKg(null, 100, 1)).toBe(0);
    expect(setVolumeKg(5, 100, null)).toBe(500);
  });
});
