// Hermetic tests for the assistant tool executors. The executors use the
// module-level `db` singleton, so we point DATABASE_PATH at a throwaway file
// BEFORE importing db.js, build the tables we need, seed, then import tools.js.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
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
  // db.ts creates indexes on these tables at import time, so they must exist
  // first. Build + seed on a pre-connection, then let the singleton open it.
  const seed = new Database(TMP_DB);
  seed.pragma('journal_mode = WAL');
  seed.exec(`
    CREATE TABLE workouts (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, notes TEXT);
    CREATE TABLE exercises (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
    CREATE TABLE workout_exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workout_id INTEGER NOT NULL, exercise_id INTEGER NOT NULL, display_order INTEGER DEFAULT 0
    );
    CREATE TABLE sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT, workout_exercise_id INTEGER NOT NULL,
      reps INTEGER, weight_kg REAL, duration_seconds INTEGER, distance_meters REAL, completed INTEGER DEFAULT 0
    );
    CREATE TABLE health_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL UNIQUE, body_weight_kg REAL,
      hrv REAL, sleep_hours REAL, calories INTEGER, protein_g REAL
    );
    CREATE TABLE user_goals (
      id INTEGER PRIMARY KEY AUTOINCREMENT, maintenance_calories INTEGER, target_calories INTEGER,
      target_protein_g REAL, target_weight_kg REAL, cut_start_date TEXT, cut_end_date TEXT,
      goal_mode TEXT, goal_mode_start_date TEXT
    );
  `);

  // Seed: a bench press with two completed sessions.
  seed.exec(`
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
  seed.close();

  process.env.DATABASE_PATH = TMP_DB;
  const dbmod = await import('../../db.js');
  sqlite = dbmod.sqlite;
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
