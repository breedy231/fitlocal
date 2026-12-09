/**
 * In-memory SQLite fixture helpers for algorithm unit tests.
 * Must NOT use the live fitlocal.db — all tests are hermetic.
 */
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/index.js';
import { localDate, addDays } from './dates.js';

export function createTestDb() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');

  // Minimal DDL matching the real schema + all migrations that the tests need
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS workouts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      location_profile TEXT,
      notes TEXT,
      effort_rating INTEGER,
      started_at TEXT,
      ended_at TEXT,
      source TEXT
    );

    CREATE TABLE IF NOT EXISTS exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      primary_muscles TEXT DEFAULT '[]',
      secondary_muscles TEXT DEFAULT '[]',
      equipment TEXT DEFAULT '[]',
      movement_type TEXT,
      description TEXT,
      image_url TEXT,
      wger_id INTEGER,
      rest_seconds INTEGER DEFAULT 60
    );

    CREATE TABLE IF NOT EXISTS workout_exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workout_id INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
      exercise_id INTEGER NOT NULL REFERENCES exercises(id),
      display_order INTEGER NOT NULL DEFAULT 0,
      superset_group INTEGER,
      swap_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workout_exercise_id INTEGER NOT NULL REFERENCES workout_exercises(id) ON DELETE CASCADE,
      reps INTEGER,
      weight_kg REAL,
      is_warmup INTEGER DEFAULT 0,
      rpe REAL,
      multiplier REAL DEFAULT 1.0,
      completed INTEGER DEFAULT 0,
      duration_seconds INTEGER,
      distance_meters REAL,
      resistance REAL,
      external_id TEXT,
      source TEXT,
      energy_kcal REAL
    );

    CREATE TABLE IF NOT EXISTS set_splits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      set_id INTEGER NOT NULL REFERENCES sets(id) ON DELETE CASCADE,
      split_index INTEGER NOT NULL,
      distance_meters REAL NOT NULL,
      duration_seconds REAL NOT NULL,
      avg_hr INTEGER
    );

    CREATE TABLE IF NOT EXISTS health_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL UNIQUE,
      resting_hr INTEGER,
      hrv REAL,
      sleep_hours REAL,
      calories INTEGER,
      protein_g REAL,
      steps INTEGER,
      body_weight_kg REAL
    );

    CREATE TABLE IF NOT EXISTS goal_phases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phase TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT,
      target_weight_kg REAL,
      weekly_deficit_kcal INTEGER
    );

    CREATE TABLE IF NOT EXISTS injury_restrictions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      notes TEXT,
      avoid_patterns TEXT NOT NULL DEFAULT '[]',
      avoid_muscles TEXT NOT NULL DEFAULT '[]',
      avoid_exercise_ids TEXT NOT NULL DEFAULT '[]',
      allow_exercise_ids TEXT NOT NULL DEFAULT '[]',
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      cleared_at TEXT
    );
  `);

  const db = drizzle(sqlite, { schema });

  // --- Seed helpers ---

  function seedExercise(name: string, restSeconds = 60, equipment: string[] = []): number {
    const result = sqlite.prepare(
      'INSERT OR IGNORE INTO exercises (name, rest_seconds, equipment) VALUES (?, ?, ?) RETURNING id'
    ).get(name, restSeconds, JSON.stringify(equipment)) as { id: number } | undefined;
    if (result) return result.id;
    return (sqlite.prepare('SELECT id FROM exercises WHERE name = ?').get(name) as { id: number }).id;
  }

  function seedWorkout(date: string): number {
    return (sqlite.prepare(
      'INSERT INTO workouts (date) VALUES (?) RETURNING id'
    ).get(date) as { id: number }).id;
  }

  function seedWorkoutExercise(workoutId: number, exerciseId: number): number {
    return (sqlite.prepare(
      'INSERT INTO workout_exercises (workout_id, exercise_id, display_order) VALUES (?, ?, 0) RETURNING id'
    ).get(workoutId, exerciseId) as { id: number }).id;
  }

  /** A performed (ticked) set by default; pass completed = 0 for a planned set that was never done. */
  function seedSet(workoutExerciseId: number, reps: number, weightKg: number, isWarmup = 0, completed = 1): number {
    return (sqlite.prepare(
      'INSERT INTO sets (workout_exercise_id, reps, weight_kg, is_warmup, multiplier, completed) VALUES (?, ?, ?, ?, 1.0, ?) RETURNING id'
    ).get(workoutExerciseId, reps, weightKg, isWarmup, completed) as { id: number }).id;
  }

  function seedHealthSnapshot(date: string, hrv: number | null, restingHr: number | null): void {
    sqlite.prepare(
      'INSERT OR REPLACE INTO health_snapshots (date, hrv, resting_hr) VALUES (?, ?, ?)'
    ).run(date, hrv, restingHr);
  }

  /**
   * Seed N sessions for an exercise hitting a given rep/weight.
   * Sessions are seeded on consecutive days counting back from today.
   */
  function seedSessions(
    exerciseId: number,
    sessions: { daysAgo: number; sets: { reps: number; weightKg: number }[] }[]
  ): void {
    for (const session of sessions) {
      const dateStr = addDays(localDate(), -session.daysAgo);
      const wId = seedWorkout(dateStr);
      const weId = seedWorkoutExercise(wId, exerciseId);
      for (const s of session.sets) {
        seedSet(weId, s.reps, s.weightKg);
      }
    }
  }

  function cleanup(): void {
    sqlite.close();
  }

  return { db, sqlite, seedExercise, seedWorkout, seedWorkoutExercise, seedSet, seedHealthSnapshot, seedSessions, cleanup };
}
