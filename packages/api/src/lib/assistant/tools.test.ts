// Hermetic tests for the assistant tool executors. The executors use the
// module-level `db` singleton, so we point DATABASE_PATH at a throwaway file
// BEFORE importing db.js, build the tables we need, seed, then import tools.js.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type DatabaseType from 'better-sqlite3';
import { localDate } from '../dates.js';

// The server runs in UTC; pin it so the "tomorrow after 7pm Central" bug
// reproduces on any machine (a Chicago laptop would hide it).
process.env.TZ = 'UTC';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-tools-${randomUUID()}.db`);

let sqlite: DatabaseType.Database;
let tools: typeof import('./tools.js');
let context: typeof import('./context.js');

beforeAll(async () => {
  // Schema comes from migrate.ts on the temp DB (so tables match production),
  // then the singleton db.js opens the same file.
  process.env.DATABASE_PATH = TMP_DB;
  await import('../../migrate.js');
  const dbmod = await import('../../db.js');
  sqlite = dbmod.sqlite;

  // Seed: a bench press with two completed sessions.
  sqlite.exec(`
    INSERT INTO exercises (id, name) VALUES
      (1, 'Barbell Bench Press'),
      (2, 'Dumbbell Bench Press'),
      (3, 'Back Squat'),
      (4, 'Tbar Row'),
      (5, 'T-Bar Row');
    INSERT INTO workouts (id, date, notes) VALUES
      (1, '2026-06-01', 'push'),
      (2, '2026-06-08', 'push');
    INSERT INTO workout_exercises (id, workout_id, exercise_id) VALUES (1, 1, 1), (2, 2, 1);
    INSERT INTO sets (workout_exercise_id, reps, weight_kg, completed) VALUES
      (1, 5, 60, 1), (1, 5, 60, 1),
      (2, 5, 62.5, 1);
  `);

  tools = await import('./tools.js');
  context = await import('./context.js');
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(() => {
  sqlite?.close();
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('log_body_weight', () => {
  it('upserts today\'s weight as kg and is idempotent', () => {
    const out = tools.executeAssistantTool('log_body_weight', { lbs: 181 });
    expect(out).toContain('181');
    const row = sqlite.prepare('SELECT body_weight_kg FROM health_snapshots WHERE date = ?').get(localDate()) as { body_weight_kg: number };
    expect(row.body_weight_kg).toBeCloseTo(82.1, 1); // 181 * 0.45359237

    // Second call overwrites, does not insert a duplicate row.
    tools.executeAssistantTool('log_body_weight', { lbs: 179 });
    const count = sqlite.prepare('SELECT COUNT(*) AS c FROM health_snapshots WHERE date = ?').get(localDate()) as { c: number };
    expect(count.c).toBe(1);
    const updated = sqlite.prepare('SELECT body_weight_kg FROM health_snapshots WHERE date = ?').get(localDate()) as { body_weight_kg: number };
    expect(updated.body_weight_kg).toBeCloseTo(81.2, 1); // 179 * 0.45359237
  });

  it('keeps the other columns of the day and replaces only the weight', () => {
    const day = '2099-03-04';
    sqlite.prepare('INSERT INTO health_snapshots (date, steps, calories, hrv, body_weight_kg) VALUES (?, ?, ?, ?, ?)').run(day, 4321, 2345, 55, 100);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(`${day}T18:00:00Z`));
    tools.executeAssistantTool('log_body_weight', { lbs: 181 });
    tools.executeAssistantTool('log_body_weight', { lbs: 179 });
    const rows = sqlite.prepare('SELECT * FROM health_snapshots WHERE date = ?').all(day) as Record<string, number>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ steps: 4321, calories: 2345, hrv: 55 });
    expect(rows[0].body_weight_kg).toBeCloseTo(81.2, 1); // 179 lbs
  });

  it('dates the row by the Central day, not the UTC day (8:30 pm CST)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T02:30:00Z')); // Dec 9, 8:30 pm CST
    expect(tools.executeAssistantTool('log_body_weight', { lbs: 181 })).toContain('2026-12-09');
    tools.executeAssistantTool('log_body_weight', { lbs: 179 });
    const rows = sqlite.prepare('SELECT body_weight_kg FROM health_snapshots WHERE date = ?').all('2026-12-09') as { body_weight_kg: number }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].body_weight_kg).toBeCloseTo(81.2, 1); // 179 lbs: the second call updated it
    expect(sqlite.prepare('SELECT COUNT(*) AS c FROM health_snapshots WHERE date = ?').get('2026-12-10')).toEqual({ c: 0 });
  });

  it('dates the row by the Central day in summer (11:30 pm CDT)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-02T04:30:00Z')); // Jul 1, 11:30 pm CDT
    tools.executeAssistantTool('log_body_weight', { lbs: 181 });
    expect(sqlite.prepare('SELECT COUNT(*) AS c FROM health_snapshots WHERE date = ?').get('2026-07-01')).toEqual({ c: 1 });
    expect(sqlite.prepare('SELECT COUNT(*) AS c FROM health_snapshots WHERE date = ?').get('2026-07-02')).toEqual({ c: 0 });
  });

  it('rejects invalid input', () => {
    expect(tools.executeAssistantTool('log_body_weight', { lbs: -5 })).toMatch(/Error/);
    expect(tools.executeAssistantTool('log_body_weight', {})).toMatch(/Error/);
  });

  it('refuses a weight that rounds to 0 kg and writes nothing', () => {
    const count = () => (sqlite.prepare('SELECT COUNT(*) AS c FROM health_snapshots').get() as { c: number }).c;
    const before = count();
    const out = tools.executeAssistantTool('log_body_weight', { lbs: 0.001 });
    expect(out).toMatch(/Error: a positive weight/);
    expect(out).not.toMatch(/Logged/);
    expect(count()).toBe(before);
  });
});

describe('get_exercise_history', () => {
  it('returns completed sets in lbs, newest session first', () => {
    const out = tools.executeAssistantTool('get_exercise_history', { name: 'bench press' });
    expect(out).toContain('Barbell Bench Press');
    expect(out).toContain('2026-06-08');
    expect(out).toContain('2026-06-01');
    // 60 kg -> 132.3 lbs, 62.5 kg -> 137.8 lbs
    expect(out).toMatch(/132\.3 lbs/);
    expect(out).toMatch(/137\.8 lbs/);
    // Newest date should appear before the older one.
    expect(out.indexOf('2026-06-08')).toBeLessThan(out.indexOf('2026-06-01'));
  });

  it('reports when no exercise matches', () => {
    expect(tools.executeAssistantTool('get_exercise_history', { name: 'zercher carry' })).toMatch(/No exercise found/);
  });

  it('treats _ as a literal underscore, not a one-character wildcard', () => {
    // Old code: 't_ar' matched 'Tbar Row' through the wildcard.
    expect(tools.executeAssistantTool('get_exercise_history', { name: 't_ar' })).toMatch(/No exercise found/);
  });

  it('treats % as a literal percent sign', () => {
    // These two rows exist only for this test. '100m Dash' is the shortest name containing "100": the old %100%% pattern picked it.
    sqlite.exec(`INSERT INTO exercises (id, name) VALUES (90, '100m Dash'), (91, '100% Effort Sled Push')`);
    try {
      const out = tools.executeAssistantTool('get_exercise_history', { name: '100%' });
      expect(out).toContain('100% Effort Sled Push');
      expect(out).not.toContain('100m Dash');
    } finally {
      sqlite.exec('DELETE FROM exercises WHERE id IN (90, 91)');
    }
  });

  it('still matches a plain name loosely', () => {
    expect(tools.executeAssistantTool('get_exercise_history', { name: ' BENCH ' })).toContain('History for Barbell Bench Press');
    expect(tools.executeAssistantTool('get_exercise_history', { name: 'tbar' })).toContain('No logged sets found for Tbar Row');
    // The hyphen is an ordinary character, so only the hyphenated name matches.
    expect(tools.executeAssistantTool('get_exercise_history', { name: 't-bar' })).toContain('No logged sets found for T-Bar Row');
  });

  it('treats a backslash in the name literally', () => {
    expect(tools.executeAssistantTool('get_exercise_history', { name: 'bench\\press' })).toMatch(/No exercise found/);
  });
});

describe('get_swap_suggestions', () => {
  it('suggests same-muscle alternatives, excluding the original', () => {
    const out = tools.executeAssistantTool('get_swap_suggestions', { exerciseName: 'Barbell Bench Press' });
    expect(out).toContain('Dumbbell Bench Press'); // shares chest
    expect(out).not.toContain('Back Squat');       // legs, different group
    expect(out).not.toMatch(/- Barbell Bench Press/); // original excluded from the list
  });

  it('does not treat a lone % as match-everything', () => {
    expect(tools.executeAssistantTool('get_swap_suggestions', { exerciseName: '%' })).toMatch(/No exercise found matching "%"/);
  });

  it('does not treat _ as a wildcard', () => {
    expect(tools.executeAssistantTool('get_swap_suggestions', { exerciseName: 't_ar' })).toMatch(/No exercise found matching/);
  });

  it('still matches a plain name loosely', () => {
    expect(tools.executeAssistantTool('get_swap_suggestions', { exerciseName: 'bench' })).toContain('Substitutes for Barbell Bench Press');
  });
});

describe('executeAssistantTool', () => {
  it('returns an error string for an unknown tool', () => {
    expect(tools.executeAssistantTool('frobnicate', {})).toMatch(/unknown tool/);
  });
});

describe('assembleContext', () => {
  it('names the Central date as today at 8:30 pm CST', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T02:30:00Z'));
    expect(context.assembleContext()).toContain('Current date: 2026-12-09');
  });
});

// Cardio and bodyweight rows, read through both the history tool and the context block.
describe('set text for cardio and bodyweight sets', () => {
  const D = '2099-02-01';
  beforeAll(() => {
    sqlite.exec(`
      INSERT INTO exercises (id, name) VALUES
        (20, 'Walking Plain'), (21, 'Walking Stale'), (22, 'Walking Secs'),
        (23, 'Walking Dist'), (24, 'Walking Oldweight'), (25, 'Walking Empty'),
        (26, 'Pushup Bodyweight'), (27, 'Weighted Dip'), (28, 'Assisted Pullup'),
        (29, 'Walking Distonly'), (30, 'Walking Gap');
      INSERT INTO workouts (id, date, notes) VALUES (20, '${D}', 'set text');
      INSERT INTO workout_exercises (id, workout_id, exercise_id, display_order) VALUES
        (20, 20, 20, 1), (21, 20, 21, 2), (22, 20, 22, 3), (23, 20, 23, 4), (24, 20, 24, 5),
        (25, 20, 25, 6), (26, 20, 26, 7), (27, 20, 27, 8), (28, 20, 28, 9), (29, 20, 29, 10);
      INSERT INTO workouts (id, date) VALUES (21, '2099-01-20'), (22, '2099-01-10');
      INSERT INTO workout_exercises (id, workout_id, exercise_id) VALUES (30, 21, 30), (31, 22, 30);
      INSERT INTO sets (workout_exercise_id, reps, weight_kg, duration_seconds, distance_meters, completed) VALUES
        (20, 30, 0, NULL, NULL, 1),
        (21, 25, 0, 1800, NULL, 1),
        (22, NULL, NULL, 1800, NULL, 1),
        (23, 30, 0, NULL, 1609.344, 1),
        (24, 30, 2290, NULL, NULL, 1),
        (25, NULL, 0, NULL, NULL, 1),
        (26, 12, 0, NULL, NULL, 1),
        (27, 8, 20, NULL, NULL, 1),
        (28, 6, -20, NULL, NULL, 1),
        (29, NULL, NULL, NULL, 3218.688, 1),
        (30, NULL, 0, NULL, NULL, 1),
        (31, 20, 0, NULL, NULL, 1);
    `);
  });

  const history = (name: string) => tools.executeAssistantTool('get_exercise_history', { name });
  const contextLine = (name: string) =>
    context.assembleContext().split('\n').find((l) => l.trim().startsWith(`${name}:`)) ?? '';

  it('reads a cardio set (reps 30, weight 0) as minutes', () => {
    expect(history('Walking Plain')).toContain(`${D}: 30 min`);
    expect(history('Walking Plain')).not.toMatch(/lbs|reps/);
    expect(contextLine('Walking Plain')).toBe('  Walking Plain: 30 min');
  });

  it('lets reps win over a stale duration_seconds', () => {
    expect(history('Walking Stale')).toContain(`${D}: 25 min`);
    expect(contextLine('Walking Stale')).toBe('  Walking Stale: 25 min');
  });

  it('falls back to duration_seconds when reps is null', () => {
    expect(history('Walking Secs')).toContain(`${D}: 30 min`);
    expect(contextLine('Walking Secs')).toBe('  Walking Secs: 30 min');
  });

  it('adds miles when there is a distance', () => {
    expect(history('Walking Dist')).toContain(`${D}: 30 min, 1 mi`);
    expect(contextLine('Walking Dist')).toBe('  Walking Dist: 30 min, 1 mi');
  });

  it('never prints a weight for cardio, even a stray non-zero weight_kg', () => {
    expect(history('Walking Oldweight')).toContain(`${D}: 30 min`);
    expect(history('Walking Oldweight')).not.toContain('lbs');
    expect(contextLine('Walking Oldweight')).toBe('  Walking Oldweight: 30 min');
  });

  it('omits a cardio set with no minutes and no distance, and the date it leaves empty', () => {
    expect(history('Walking Empty')).toBe('No logged sets found for Walking Empty.');
    expect(context.assembleContext()).not.toContain('Walking Empty');
  });

  it('keeps a distance-only cardio set', () => {
    expect(history('Walking Distonly')).toContain(`${D}: 2 mi`);
    expect(contextLine('Walking Distonly')).toBe('  Walking Distonly: 2 mi');
  });

  it('does not let a date with no readable sets take a history slot', () => {
    const out = tools.executeAssistantTool('get_exercise_history', { name: 'Walking Gap', limit: 1 });
    expect(out).toContain('2099-01-10: 20 min');
    expect(out).not.toContain('2099-01-20');
  });

  it('reads a bodyweight set (reps 12, weight 0) as reps', () => {
    expect(history('Pushup Bodyweight')).toContain(`${D}: 12 reps`);
    expect(history('Pushup Bodyweight')).not.toContain('lbs');
    expect(contextLine('Pushup Bodyweight')).toBe('  Pushup Bodyweight: 12 reps');
  });

  it('still reads weighted and assisted (negative) sets as reps x lbs', () => {
    expect(history('Weighted Dip')).toContain(`${D}: 8 x 44.1 lbs`);
    expect(contextLine('Weighted Dip')).toBe('  Weighted Dip: 8 x 44.1 lbs');
    expect(history('Assisted Pullup')).toContain(`${D}: 6 x -44.1 lbs`);
    expect(contextLine('Assisted Pullup')).toBe('  Assisted Pullup: 6 x -44.1 lbs');
  });
});
