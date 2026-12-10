import { sqliteTable, text, integer, real, customType } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import { parseStringList } from '../lib/json-list.js';

// A TEXT column holding a JSON array of strings. Writes are the same JSON text
// Drizzle's json text mode wrote. Reads never throw: that mode is a bare
// JSON.parse, so one malformed row 500ed every query that returned it.
// Unreadable text or non-array JSON reads [], like the raw-SQL paths
// (parseStringList). SQL NULL never reaches fromDriver and reads null.
const jsonStringList = customType<{ data: string[]; driverData: string }>({
  dataType() {
    return 'text';
  },
  toDriver(value) {
    return JSON.stringify(value);
  },
  fromDriver(raw) {
    return parseStringList(raw);
  },
});

export const workouts = sqliteTable('workouts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull(),
  locationProfile: text('location_profile'),
  notes: text('notes'),
  effortRating: integer('effort_rating'),
  startedAt: text('started_at'),
  endedAt: text('ended_at'),
  // 'apple_health' only for standalone workouts created by Apple cardio ingest
  // (#93). Manual workouts stay NULL.
  source: text('source'),
});

export const exercises = sqliteTable('exercises', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  primaryMuscles: jsonStringList('primary_muscles').default(sql`'[]'`),
  secondaryMuscles: jsonStringList('secondary_muscles').default(sql`'[]'`),
  equipment: jsonStringList('equipment').default(sql`'[]'`),
  movementType: text('movement_type'),
  description: text('description'),
  imageUrl: text('image_url'),
  wgerId: integer('wger_id'),
  restSeconds: integer('rest_seconds').default(60),
});

export const workoutExercises = sqliteTable('workout_exercises', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  workoutId: integer('workout_id').notNull().references(() => workouts.id, { onDelete: 'cascade' }),
  exerciseId: integer('exercise_id').notNull().references(() => exercises.id),
  displayOrder: integer('display_order').notNull().default(0),
  supersetGroup: integer('superset_group'),
  swapReason: text('swap_reason'),
});

export const sets = sqliteTable('sets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  workoutExerciseId: integer('workout_exercise_id').notNull().references(() => workoutExercises.id, { onDelete: 'cascade' }),
  reps: integer('reps'),
  weightKg: real('weight_kg'),
  isWarmup: integer('is_warmup', { mode: 'boolean' }).default(false),
  rpe: real('rpe'),
  multiplier: real('multiplier').default(1.0),
  durationSeconds: integer('duration_seconds'),
  distanceMeters: real('distance_meters'),
  resistance: real('resistance'),
  completed: integer('completed', { mode: 'boolean' }).default(false),
  // Apple cardio ingest (#93). All nullable so manual sets are unaffected.
  externalId: text('external_id'), // Apple HKWorkout UUID — idempotency key (partial-unique index)
  source: text('source'), // 'apple_health' when measured fields came from Apple, else NULL
  energyKcal: real('energy_kcal'), // Apple-measured active energy for the session
});

export const muscleGroups = sqliteTable('muscle_groups', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
});

export const equipmentProfiles = sqliteTable('equipment_profiles', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  availableEquipment: text('available_equipment', { mode: 'json' }).$type<string[]>().default(sql`'[]'`),
});

export const programs = sqliteTable('programs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  description: text('description'),
  daysPerWeek: integer('days_per_week'),
  durationWeeks: integer('duration_weeks'),
  source: text('source'), // e.g. 'muscleandstrength.com'
  cardioPlan: text('cardio_plan', { mode: 'json' }).$type<{ week: number; sessions: number[] }[]>(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
});

export const programDays = sqliteTable('program_days', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  programId: integer('program_id').notNull().references(() => programs.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), // e.g. 'Push A', 'Pull B'
  dayOrder: integer('day_order').notNull(), // 0-based position in the cycle
  musclesFocus: text('muscles_focus'), // e.g. 'Chest, Shoulders & Triceps'
});

export const programExercises = sqliteTable('program_exercises', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  programDayId: integer('program_day_id').notNull().references(() => programDays.id, { onDelete: 'cascade' }),
  exerciseName: text('exercise_name').notNull(), // raw name from PDF
  exerciseId: integer('exercise_id').references(() => exercises.id), // linked after matching
  displayOrder: integer('display_order').notNull().default(0),
  targetSets: integer('target_sets'),
  targetReps: text('target_reps'), // '15' or 'AMRAP' — text to handle special notations
  restSeconds: integer('rest_seconds'),
  notes: text('notes'), // e.g. '20% less weight than working sets'
});

export const activeProgram = sqliteTable('active_program', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  programId: integer('program_id').notNull().references(() => programs.id, { onDelete: 'cascade' }),
  startDate: text('start_date').notNull(),
  currentDayIndex: integer('current_day_index').notNull().default(0), // which program_day is next
});

export const achievements = sqliteTable('achievements', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  key: text('key').notNull().unique(), // e.g. 'workouts_100', 'streak_4'
  name: text('name').notNull(),
  description: text('description').notNull(),
  icon: text('icon').notNull(), // emoji
  unlockedAt: text('unlocked_at'),
});

export const challenges = sqliteTable('challenges', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  month: text('month').notNull(), // '2026-04'
  type: text('type').notNull(), // 'workouts' | 'sets' | 'volume'
  description: text('description').notNull(),
  targetValue: real('target_value').notNull(),
  unit: text('unit').notNull(),
  completed: integer('completed', { mode: 'boolean' }).default(false),
  completedAt: text('completed_at'),
});

export const healthSnapshots = sqliteTable('health_snapshots', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  // One row per day: unique index idx_health_snapshots_date (migrate.ts).
  date: text('date').notNull().unique('idx_health_snapshots_date'),
  restingHr: integer('resting_hr'),
  hrv: integer('hrv'),
  sleepHours: real('sleep_hours'),
  calories: integer('calories'),
  proteinG: real('protein_g'),
  steps: integer('steps'),
  bodyWeightKg: real('body_weight_kg'),
  bodyFatPct: real('body_fat_pct'),
  leanMassKg: real('lean_mass_kg'),
  waistCm: real('waist_cm'),
});

export const routines = sqliteTable('routines', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  exercises: text('exercises', { mode: 'json' }).$type<{ exerciseName: string; exerciseId: number | null; targetSets: number; targetReps: string }[]>().notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
});

export const userGoals = sqliteTable('user_goals', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  maintenanceCalories: integer('maintenance_calories'),
  targetCalories: integer('target_calories'),
  targetProteinG: real('target_protein_g'),
  targetWeightKg: real('target_weight_kg'),
  cutStartDate: text('cut_start_date'),
  cutEndDate: text('cut_end_date'),
  maxHr: integer('max_hr'),
  goalMode: text('goal_mode'),
  goalModeStartDate: text('goal_mode_start_date'),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
});

// Per-workout Apple Watch heart-rate samples (#59), thinned to ~1/10s. Bucketed
// to a workout by its [started_at, ended_at] window at ingest time.
export const workoutHrSamples = sqliteTable('workout_hr_samples', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  workoutId: integer('workout_id').notNull().references(() => workouts.id, { onDelete: 'cascade' }),
  t: text('t').notNull(),
  bpm: integer('bpm').notNull(),
});

// Per-set running/cycling splits from an Apple cardio session (#93). Cascade-
// deletes with the set. split_index is 1-based; distance/duration required.
export const setSplits = sqliteTable('set_splits', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  setId: integer('set_id').notNull().references(() => sets.id, { onDelete: 'cascade' }),
  splitIndex: integer('split_index').notNull(),
  distanceMeters: real('distance_meters').notNull(),
  durationSeconds: real('duration_seconds').notNull(),
  avgHr: integer('avg_hr'),
});

// Web Push subscriptions (#78) — one row per subscribed browser/device.
// Upserted by endpoint (UNIQUE) so re-subscribing a device just refreshes keys.
export const pushSubscriptions = sqliteTable('push_subscriptions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
});
