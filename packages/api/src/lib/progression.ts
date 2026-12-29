import { sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schemaTypes from '../schema/index.js';
import { getMusclesForExercise, SEATED_FREE_WEIGHT_PRESS } from './recovery.js';
import { localDate } from './session-window.js';
import { PERFORMED_SET } from './performed-sets.js';
import { CARDIO_PATTERN, deloadWeightKg, progressWeightKg, snapKgToPlateGrid, type ProgressionDirective } from 'fitlocal-shared';

type DB = BetterSQLite3Database<typeof schemaTypes>;

export type ExerciseClass = 'barbell_compound' | 'dumbbell_compound' | 'accessory' | 'bodyweight' | 'cardio';
export type { ProgressionDirective };

export interface RepRange {
  min: number;
  max: number;
  jump: number; // kg
}

export interface ProgressionResult {
  weightKg: number;
  reps: number;
  sets: number;
  directive: ProgressionDirective;
  repRange: RepRange;
  classification: ExerciseClass;
  isEstimate?: boolean;
  /** Set when the weight was lowered because of time off (whole days since last performed). */
  layoffDays?: number;
  /** On an 'up' result: the last working weight, for callers that hold instead of progressing. */
  heldWeightKg?: number;
}

// --- Return-from-layoff rule ---

/**
 * Conservative defaults, not PT guidance. Applied per exercise from the days
 * since it was last performed. Bands are checked from the largest minDays down.
 */
export const LAYOFF_MIN_DAYS = 21;
export const LAYOFF_BANDS: readonly { minDays: number; factor: number }[] = [
  { minDays: 84, factor: 0.7 },
  { minDays: 42, factor: 0.8 },
  { minDays: LAYOFF_MIN_DAYS, factor: 0.9 },
];

/** Whole calendar days from `date` (YYYY-MM-DD) to today in the user's timezone. */
export function daysSinceDate(date: string, now: Date = new Date()): number {
  const a = Date.parse(`${date}T12:00:00Z`);
  const b = Date.parse(`${localDate(now)}T12:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

export function layoffFactor(daysSince: number): number | null {
  for (const band of LAYOFF_BANDS) {
    if (daysSince >= band.minDays) return band.factor;
  }
  return null;
}

/**
 * Returns a lighter-start result when the exercise has been off for 21+ days,
 * else null. Unweighted exercises (bodyweight with no load, cardio) are never
 * touched. Reuses the 'deload' directive; `layoffDays` tells the UI why.
 *
 * Positive counterweight machines (named "Assisted") invert the load: a lighter
 * start means MORE counterweight, so they divide by the factor instead. A negative
 * weight (assisted lift logged as less than zero) is handled by deloadWeightKg
 * itself, which adds assistance, for any exercise name.
 */
const ASSISTED = /\bassisted\b/i;

function layoffResult(
  exerciseName: string,
  lastDate: string,
  lastWeight: number,
  classification: ExerciseClass,
  repRange: RepRange,
  sets: number,
  now: Date,
): ProgressionResult | null {
  if (classification === 'cardio' || lastWeight === 0) return null;
  const days = daysSinceDate(lastDate, now);
  const factor = layoffFactor(days);
  if (factor === null) return null;
  // On the 2.5 lb plate grid, and always a real step: lighter, or for an
  // assisted machine more counterweight.
  const weightKg = lastWeight < 0
    ? deloadWeightKg(lastWeight, factor)
    : ASSISTED.test(exerciseName)
    ? progressWeightKg(lastWeight, lastWeight / factor - lastWeight)
    : deloadWeightKg(lastWeight, factor);
  return {
    weightKg,
    reps: repRange.min + Math.floor((repRange.max - repRange.min) / 2),
    sets,
    directive: 'deload',
    repRange,
    classification,
    layoffDays: days,
  };
}

// --- Classification ---

const BARBELL_COMPOUND = /barbell\s*(bench|squat|deadlift|overhead\s*press|row|pendlay|hip\s*thrust|front\s*squat|incline\s*bench|romanian\s*deadlift)|bench\s*press\s*\(barbell\)|squat\s*\(barbell\)/i;
const DUMBBELL_COMPOUND = /dumbbell\s*(press|row|lunge|fly|curl|bench|squat|shoulder\s*press|floor\s*press)|arnold\s*press/i;
const BODYWEIGHT = /bodyweight|pull.?up|push.?up|dip|chin.?up|muscle.?up|pistol|l-sit|plank|crunch|dead.?bug|windshield|russian\s*twist|toe\s*toucher|vertical\s*knee/i;

export function classifyExercise(name: string): ExerciseClass {
  if (CARDIO_PATTERN.test(name)) return 'cardio';
  if (BODYWEIGHT.test(name)) return 'bodyweight';
  if (BARBELL_COMPOUND.test(name)) return 'barbell_compound';
  if (DUMBBELL_COMPOUND.test(name)) return 'dumbbell_compound';
  return 'accessory';
}

export function getRepRange(classification: ExerciseClass): RepRange {
  switch (classification) {
    case 'barbell_compound':  return { min: 4, max: 6, jump: 2.5 };
    case 'dumbbell_compound': return { min: 6, max: 10, jump: 2 };
    case 'accessory':         return { min: 8, max: 12, jump: 1 };
    case 'bodyweight':        return { min: 8, max: 15, jump: 0 };
    case 'cardio':            return { min: 1, max: 1, jump: 0 };
  }
}

// --- Session history ---

interface SessionSetRow {
  workout_date: string;
  reps: number;
  weight_kg: number;
}

interface SessionSummary {
  date: string;
  sets: { reps: number; weightKg: number }[];
}

function getRecentSessions(exerciseId: number, db: DB, count = 3): SessionSummary[] {
  const rows = db.all<SessionSetRow>(sql`
    SELECT w.date as workout_date, s.reps, s.weight_kg
    FROM sets s
    JOIN workout_exercises we ON s.workout_exercise_id = we.id
    JOIN workouts w ON we.workout_id = w.id
    WHERE we.exercise_id = ${exerciseId}
      AND s.is_warmup = 0
      AND s.reps > 0
      AND ${PERFORMED_SET()}
    ORDER BY w.date DESC, s.id ASC
  `);

  // Group by date, take latest `count` sessions
  const byDate = new Map<string, { reps: number; weightKg: number }[]>();
  for (const r of rows) {
    if (!byDate.has(r.workout_date)) byDate.set(r.workout_date, []);
    byDate.get(r.workout_date)!.push({ reps: r.reps, weightKg: r.weight_kg });
  }

  const sessions: SessionSummary[] = [];
  for (const [date, sets] of byDate) {
    sessions.push({ date, sets });
    if (sessions.length >= count) break;
  }

  return sessions;
}

// --- Progression logic ---

/**
 * The weight a session's suggestion starts from: the first set's weight. A
 * session that opens unweighted and then adds load (0, 10, 10 kg on a dip)
 * starts from the first weight above 0 instead. Any negative (assisted) set in
 * the session keeps the plain first-set weight.
 */
function startingWeightKg(sets: { weightKg: number | null }[]): number {
  const first = sets[0]?.weightKg ?? 0;
  if (first !== 0) return first;
  if (sets.some(s => (s.weightKg ?? 0) < 0)) return first;
  return sets.find(s => (s.weightKg ?? 0) > 0)?.weightKg ?? first;
}

export function computeProgression(exerciseId: number, exerciseName: string, db: DB, now: Date = new Date()): ProgressionResult {
  const classification = classifyExercise(exerciseName);
  const repRange = getRepRange(classification);
  const defaultSets = classification === 'cardio' ? 1 : 3;

  // No history — try muscle-group estimation, else return defaults
  const sessions = getRecentSessions(exerciseId, db);
  if (sessions.length === 0) {
    const estimated = estimateWeightForNewExercise(exerciseName, db);
    return {
      weightKg: estimated,
      reps: repRange.min + Math.floor((repRange.max - repRange.min) / 2),
      sets: defaultSets,
      directive: 'hold',
      repRange,
      classification,
      isEstimate: estimated > 0,
    };
  }

  const latest = sessions[0];
  const lastWeight = startingWeightKg(latest.sets);
  const lastAvgReps = Math.round(latest.sets.reduce((s, x) => s + x.reps, 0) / latest.sets.length);

  // Cardio and bodyweight without weight don't progress the same way
  if (classification === 'cardio') {
    return {
      weightKg: 0,
      reps: 1,
      sets: 1,
      directive: 'hold',
      repRange,
      classification,
    };
  }

  const layoff = layoffResult(exerciseName, latest.date, lastWeight, classification, repRange, defaultSets, now);
  if (layoff) return layoff;

  // Evaluate recent sessions against rep range
  const hitTarget = sessions.map(session => {
    // All working sets hit the top of the rep range
    return session.sets.every(s => s.reps >= repRange.max);
  });

  const missedMin = sessions.map(session => {
    // Any working set failed to reach the bottom of the rep range
    return session.sets.some(s => s.reps < repRange.min);
  });

  // Count how many of the recent sessions hit target or missed min
  const hitCount = hitTarget.filter(Boolean).length;
  const missCount = missedMin.filter(Boolean).length;

  // PROGRESS: Hit top of range in 2+ of last 3 sessions
  if (hitCount >= 2 && repRange.jump > 0) {
    return {
      weightKg: progressWeightKg(lastWeight, repRange.jump),
      heldWeightKg: lastWeight,
      reps: repRange.min,
      sets: defaultSets,
      directive: 'up',
      repRange,
      classification,
    };
  }

  // DELOAD: Missed bottom of range in 2+ of last 3 sessions
  if (missCount >= 2 && sessions.length >= 2) {
    const deloadWeight = deloadWeightKg(lastWeight);
    return {
      weightKg: deloadWeight,
      reps: repRange.min + Math.floor((repRange.max - repRange.min) / 2),
      sets: defaultSets,
      directive: 'deload',
      repRange,
      classification,
    };
  }

  // HOLD: Keep weight, suggest reps based on recent performance
  let suggestedReps = lastAvgReps;
  // If they hit the top last session but not consistently enough to progress, nudge up
  if (hitTarget[0] && suggestedReps < repRange.max) {
    suggestedReps = repRange.max;
  }
  // Clamp to rep range
  suggestedReps = Math.max(repRange.min, Math.min(repRange.max, suggestedReps));

  // For bodyweight: progress by adding reps. The load (added, none, or
  // assisted) is held while reps go up, same as the hold branch below.
  if (classification === 'bodyweight' && hitCount >= 2) {
    return {
      weightKg: lastWeight,
      reps: Math.min(repRange.max + 2, lastAvgReps + 1),
      sets: defaultSets,
      directive: 'up',
      repRange,
      classification,
    };
  }

  return {
    weightKg: lastWeight,
    reps: suggestedReps,
    sets: defaultSets,
    directive: 'hold',
    repRange,
    classification,
  };
}

// --- Strength estimation for new exercises ---

// Conversion factors when comparing across exercise types
const TYPE_CONVERSIONS: Record<string, Record<string, number>> = {
  barbell_compound:  { dumbbell_compound: 1.6, accessory: 2.0 },
  dumbbell_compound: { barbell_compound: 0.6, accessory: 1.25 },
  accessory:         { barbell_compound: 0.5, dumbbell_compound: 0.8 },
};

interface StrengthRow {
  exercise_name: string;
  weight_kg: number;
}

export function estimateWeightForNewExercise(exerciseName: string, db: DB): number {
  const targetClass = classifyExercise(exerciseName);
  if (targetClass === 'bodyweight' || targetClass === 'cardio') return 0;

  // Get target muscles from the exercise name
  const targetMuscles = getMusclesForExercise(exerciseName);
  if (targetMuscles.length === 0) return 0;

  // Find recent working weights for exercises sharing primary muscles
  // Assisted (negative) sets are left out on purpose: see Specs/59.
  const rows = db.all<StrengthRow>(sql`
    SELECT e.name as exercise_name, s.weight_kg
    FROM sets s
    JOIN workout_exercises we ON s.workout_exercise_id = we.id
    JOIN workouts w ON we.workout_id = w.id
    JOIN exercises e ON we.exercise_id = e.id
    WHERE s.is_warmup = 0
      AND s.reps > 0
      AND s.weight_kg > 0
      AND ${PERFORMED_SET()}
    ORDER BY w.date DESC
    LIMIT 500
  `);

  if (rows.length === 0) return 0;

  // A seated/standing free-weight press is only a reference for another one:
  // a barbell press weight says little about a first lateral raise or Arnold press.
  const targetIsSeatedPress = SEATED_FREE_WEIGHT_PRESS.test(exerciseName);

  // Group by exercise, keeping only exercises that share a primary muscle
  const byExercise = new Map<string, number[]>();
  for (const r of rows) {
    if (!targetIsSeatedPress && SEATED_FREE_WEIGHT_PRESS.test(r.exercise_name)) continue;
    const muscles = getMusclesForExercise(r.exercise_name);
    const shared = muscles.some(m => targetMuscles.includes(m));
    if (!shared) continue;
    if (!byExercise.has(r.exercise_name)) byExercise.set(r.exercise_name, []);
    byExercise.get(r.exercise_name)!.push(r.weight_kg);
  }

  if (byExercise.size === 0) return 0;

  // Compute average working weight per exercise, then adjust by type conversion
  let totalAdjusted = 0;
  let count = 0;

  for (const [name, weights] of byExercise) {
    const refClass = classifyExercise(name);
    const avgWeight = weights.reduce((a, b) => a + b, 0) / weights.length;

    // Apply conversion factor if exercise types differ
    let factor = 1.0;
    if (refClass !== targetClass) {
      factor = TYPE_CONVERSIONS[targetClass]?.[refClass] ?? 1.0;
    }

    totalAdjusted += avgWeight * factor;
    count++;
  }

  if (count === 0) return 0;

  const estimate = totalAdjusted / count;

  // Apply 80% safety factor and put it on the 2.5 lb plate grid
  const conservative = estimate * 0.8;
  return snapKgToPlateGrid(conservative);
}

// --- Batch progression (avoids N+1) ---

function getRecentSessionsBatch(exerciseIds: number[], db: DB, count = 3): Map<number, SessionSummary[]> {
  if (exerciseIds.length === 0) return new Map();

  const placeholders = exerciseIds.map(() => '?').join(',');
  const rows = db.all<SessionSetRow & { exercise_id: number }>(
    sql`SELECT we.exercise_id, w.date as workout_date, s.reps, s.weight_kg
    FROM sets s
    JOIN workout_exercises we ON s.workout_exercise_id = we.id
    JOIN workouts w ON we.workout_id = w.id
    WHERE we.exercise_id IN (${sql.join(exerciseIds.map(id => sql`${id}`), sql`, `)})
      AND s.is_warmup = 0
      AND s.reps > 0
      AND ${PERFORMED_SET()}
    ORDER BY w.date DESC, s.id ASC`
  );

  // Group by exerciseId → date → sets
  const byExercise = new Map<number, Map<string, { reps: number; weightKg: number }[]>>();
  for (const r of rows) {
    if (!byExercise.has(r.exercise_id)) byExercise.set(r.exercise_id, new Map());
    const byDate = byExercise.get(r.exercise_id)!;
    if (!byDate.has(r.workout_date)) byDate.set(r.workout_date, []);
    byDate.get(r.workout_date)!.push({ reps: r.reps, weightKg: r.weight_kg });
  }

  const result = new Map<number, SessionSummary[]>();
  for (const [exId, byDate] of byExercise) {
    const sessions: SessionSummary[] = [];
    for (const [date, sets] of byDate) {
      sessions.push({ date, sets });
      if (sessions.length >= count) break;
    }
    result.set(exId, sessions);
  }
  return result;
}

/**
 * Compute progression for multiple exercises at once, using a single DB query.
 */
export function computeProgressionBatch(
  exercises: { id: number; name: string }[],
  db: DB,
  now: Date = new Date(),
): Map<number, ProgressionResult> {
  const ids = exercises.map(e => e.id);
  const sessionsByExercise = getRecentSessionsBatch(ids, db);
  const results = new Map<number, ProgressionResult>();

  for (const ex of exercises) {
    const classification = classifyExercise(ex.name);
    const repRange = getRepRange(classification);
    const defaultSets = classification === 'cardio' ? 1 : 3;
    const sessions = sessionsByExercise.get(ex.id) ?? [];

    if (sessions.length === 0) {
      const estimated = estimateWeightForNewExercise(ex.name, db);
      results.set(ex.id, {
        weightKg: estimated,
        reps: repRange.min + Math.floor((repRange.max - repRange.min) / 2),
        sets: defaultSets,
        directive: 'hold',
        repRange,
        classification,
        isEstimate: estimated > 0,
      });
      continue;
    }

    const latest = sessions[0];
    const lastWeight = startingWeightKg(latest.sets);
    const lastAvgReps = Math.round(latest.sets.reduce((s, x) => s + x.reps, 0) / latest.sets.length);

    if (classification === 'cardio') {
      results.set(ex.id, { weightKg: 0, reps: 1, sets: 1, directive: 'hold', repRange, classification });
      continue;
    }

    const layoff = layoffResult(ex.name, latest.date, lastWeight, classification, repRange, defaultSets, now);
    if (layoff) {
      results.set(ex.id, layoff);
      continue;
    }

    const hitTarget = sessions.map(session => session.sets.every(s => s.reps >= repRange.max));
    const missedMin = sessions.map(session => session.sets.some(s => s.reps < repRange.min));
    const hitCount = hitTarget.filter(Boolean).length;
    const missCount = missedMin.filter(Boolean).length;

    if (hitCount >= 2 && repRange.jump > 0) {
      results.set(ex.id, { weightKg: progressWeightKg(lastWeight, repRange.jump), heldWeightKg: lastWeight, reps: repRange.min, sets: defaultSets, directive: 'up', repRange, classification });
      continue;
    }

    if (missCount >= 2 && sessions.length >= 2) {
      results.set(ex.id, { weightKg: deloadWeightKg(lastWeight), reps: repRange.min + Math.floor((repRange.max - repRange.min) / 2), sets: defaultSets, directive: 'deload', repRange, classification });
      continue;
    }

    let suggestedReps = lastAvgReps;
    if (hitTarget[0] && suggestedReps < repRange.max) suggestedReps = repRange.max;
    suggestedReps = Math.max(repRange.min, Math.min(repRange.max, suggestedReps));

    if (classification === 'bodyweight' && hitCount >= 2) {
      results.set(ex.id, { weightKg: lastWeight, reps: Math.min(repRange.max + 2, lastAvgReps + 1), sets: defaultSets, directive: 'up', repRange, classification });
      continue;
    }

    results.set(ex.id, { weightKg: lastWeight, reps: suggestedReps, sets: defaultSets, directive: 'hold', repRange, classification });
  }

  return results;
}

/** Whole days from date a to date b (both YYYY-MM-DD). */
function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}

/**
 * Exercises whose working weight went up within the last `withinDays` days (#132).
 * A session counts as an increase when its heaviest working set is heavier than
 * the heaviest working set of the session before it. Lean-out mode uses this to
 * allow at most one weight increase per lift per `withinDays`.
 *
 * @param today the user's calendar date (America/Chicago), YYYY-MM-DD
 */
export function recentWeightIncreaseIds(exerciseIds: number[], db: DB, today: string, withinDays = 7): Set<number> {
  const result = new Set<number>();
  if (exerciseIds.length === 0) return result;
  const rows = db.all<{ exercise_id: number; workout_date: string; max_kg: number }>(
    sql`SELECT we.exercise_id, w.date as workout_date, MAX(s.weight_kg) as max_kg
    FROM sets s
    JOIN workout_exercises we ON s.workout_exercise_id = we.id
    JOIN workouts w ON we.workout_id = w.id
    WHERE we.exercise_id IN (${sql.join(exerciseIds.map(id => sql`${id}`), sql`, `)})
      AND s.is_warmup = 0
      AND s.reps > 0
      AND s.weight_kg <> 0
      AND ${PERFORMED_SET()}
      AND w.date <= ${today}
    GROUP BY we.exercise_id, w.date
    ORDER BY we.exercise_id, w.date`
  );
  let prev: { exercise_id: number; max_kg: number } | null = null;
  for (const r of rows) {
    if (prev && prev.exercise_id === r.exercise_id && r.max_kg > prev.max_kg
        && dayDiff(r.workout_date, today) < withinDays) {
      result.add(r.exercise_id);
    }
    prev = r;
  }
  return result;
}
