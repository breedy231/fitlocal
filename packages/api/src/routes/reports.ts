import { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { CARDIO_PATTERN, MOBILITY_PATTERN, type ExerciseDataPoint } from 'fitlocal-shared';
import { db, schema } from '../db.js';
import { getMusclesForExercise } from '../lib/recovery.js';
import { epley1RMSql } from '../lib/strength.js';
import { localDate, addDays, mondayOf, mondayOfSql, daysBetween } from '../lib/session-window.js';
import { parseStringList } from '../lib/json-list.js';
import { PERFORMED_EXERCISE, PERFORMED_SET } from '../lib/performed-sets.js';
import { SET_VOLUME } from '../lib/volume.js';

// Monday of each workout's Mon-Sun week: the bucket for weekly rollups.
const WEEK_START_SQL = sql.raw(mondayOfSql('w.date'));

// Single source for the SQL e1RM expression (same rules as epley1RM()).
const E1RM_SQL = sql.raw(epley1RMSql('s.weight_kg', 's.reps'));

// Stretching / mobility / foam-rolling exercises are warm-up & cooldown
// movements, not trained lifts — they carry no weight and would distort every
// report (frequency, volume, muscle distribution, PRs, progression). Names are
// the only reliable signal (these rows have no muscle tags / movement_type), so
// we resolve MOBILITY_PATTERN (packages/shared/src/mobility.ts — single source
// of truth) to IDs in JS and exclude them, rather than maintaining a pile of SQL
// LIKEs.
// Resolved per call, not cached: exercises can be created, renamed or deleted at
// runtime (POST/PUT/DELETE /exercises and the import routes), and a stale list
// misclassifies them until restart. The table is a few hundred rows in a
// single-user SQLite app, so one `SELECT id, name` plus two regex passes is
// cheaper than tracking every mutation path.
function classifiedExerciseIds(): { mobility: number[]; cardio: number[] } {
  const rows = db.all(sql`SELECT id, name FROM exercises`) as { id: number; name: string }[];
  return {
    mobility: rows.filter((r) => MOBILITY_PATTERN.test(r.name)).map((r) => r.id),
    cardio: rows.filter((r) => CARDIO_PATTERN.test(r.name)).map((r) => r.id),
  };
}
function mobilityExerciseIds(): number[] {
  return classifiedExerciseIds().mobility;
}

// json_group_array(DISTINCT primary_muscles) gives a JSON array whose items are
// each exercise's stored text (itself a JSON array) or null. Parse both levels
// tolerantly: a bad row contributes nothing instead of failing the report.
function calendarMuscles(muscleGroups: string | null): string[] {
  let items: unknown;
  try { items = JSON.parse(muscleGroups || '[]'); } catch { return []; }
  return Array.isArray(items) ? items.flatMap(parseStringList) : [];
}

// Reusable SQL fragment excluding stretching/mobility exercises (call site joins
// `exercises e`). Supersedes the old `name LIKE '%stretch%'` check — the pattern
// covers stretch + foam roll + cat-cows, poses, circles, dead hangs, etc.
function STRENGTH_ONLY() {
  const ids = mobilityExerciseIds();
  if (ids.length === 0) return sql`1=1`;
  return sql.raw(`e.id NOT IN (${ids.join(',')})`);
}

// Cardio exercises (treadmill, rowing, etc.) are logged with distance/duration,
// not weight. Legacy rows predating the dedicated distance_meters column stored
// miles/meters in weight_kg, so any weight-based aggregation (PRs, 1RM,
// progression, total volume) that includes them surfaces nonsense — e.g. a
// "5,050 lb" rower (issue #57). CARDIO_PATTERN is the single source of truth for
// the classification (packages/shared/src/cardio.ts); we resolve it to exercise
// IDs in JS rather than redefining the regex in SQL, then exclude those IDs from
// weight-based queries.
function cardioExerciseIds(): number[] {
  return classifiedExerciseIds().cardio;
}

function parseExcludeIds(raw?: string): number[] {
  if (!raw) return [];
  return raw.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
}

function excludeFilter(excludeIds: number[]) {
  if (excludeIds.length === 0) return sql`1=1`;
  return sql.raw(`e.id NOT IN (${excludeIds.join(',')})`);
}

// SQL fragment excluding cardio exercises — plus any user-supplied exclusions —
// from weight-based stats. Use in place of excludeFilter() for weight queries.
function strengthOnlyFilter(extraExcludeIds: number[] = []) {
  const ids = [...new Set([...cardioExerciseIds(), ...extraExcludeIds])];
  if (ids.length === 0) return sql`1=1`;
  return sql.raw(`e.id NOT IN (${ids.join(',')})`);
}

// Benchmark categories with thresholds (1RM / bodyweight ratios)
// Each category has regex patterns to match, checked in order (first match wins per exercise)
// "skip" patterns prevent false positives (e.g. "dumbbell bench press" should NOT match "bench press")
interface BenchmarkCategory {
  label: string;
  match: RegExp;
  skip?: RegExp;
  thresholds: Record<'male' | 'female', Record<string, number>>;
}

const BENCHMARK_CATEGORIES: BenchmarkCategory[] = [
  {
    label: 'Bench Press',
    match: /\bbarbell bench press\b|^bench press$/i,
    skip: /dumbbell|incline|decline|close.grip|smith|machine/i,
    thresholds: {
      male: { beginner: 0.5, novice: 0.75, intermediate: 1.0, advanced: 1.25, elite: 1.5 },
      female: { beginner: 0.25, novice: 0.5, intermediate: 0.75, advanced: 1.0, elite: 1.15 },
    },
  },
  {
    label: 'Squat',
    match: /\bback squat\b|^barbell squat$/i,
    skip: /front|dumbbell|goblet|split|smith|machine|sumo|air|kneeling|kettlebell|pistol/i,
    thresholds: {
      male: { beginner: 0.75, novice: 1.0, intermediate: 1.5, advanced: 1.75, elite: 2.25 },
      female: { beginner: 0.5, novice: 0.75, intermediate: 1.0, advanced: 1.5, elite: 1.75 },
    },
  },
  {
    label: 'Deadlift',
    match: /^deadlift$|^barbell deadlift$|^conventional deadlift$/i,
    skip: /romanian|stiff|sumo|dumbbell|smith|landmine|trap bar/i,
    thresholds: {
      male: { beginner: 1.0, novice: 1.25, intermediate: 1.75, advanced: 2.25, elite: 2.75 },
      female: { beginner: 0.5, novice: 0.75, intermediate: 1.25, advanced: 1.5, elite: 2.0 },
    },
  },
  {
    label: 'Overhead Press',
    match: /\b(overhead|ohp|military)\s*press\b/i,
    skip: /dumbbell|kettlebell|single.arm|seated|machine|smith|push/i,
    thresholds: {
      male: { beginner: 0.35, novice: 0.55, intermediate: 0.65, advanced: 0.85, elite: 1.05 },
      female: { beginner: 0.2, novice: 0.35, intermediate: 0.5, advanced: 0.65, elite: 0.8 },
    },
  },
  {
    label: 'Barbell Row',
    match: /\bbarbell row\b|^bent.over.*row$/i,
    skip: /dumbbell|cable|machine|t.bar|seated/i,
    thresholds: {
      male: { beginner: 0.5, novice: 0.65, intermediate: 0.85, advanced: 1.05, elite: 1.3 },
      female: { beginner: 0.3, novice: 0.45, intermediate: 0.6, advanced: 0.75, elite: 0.95 },
    },
  },
  {
    label: 'Hip Thrust',
    match: /\bbarbell hip thrust\b/i,
    skip: /dumbbell|machine|single/i,
    thresholds: {
      male: { beginner: 0.75, novice: 1.0, intermediate: 1.5, advanced: 2.0, elite: 2.5 },
      female: { beginner: 0.5, novice: 1.0, intermediate: 1.5, advanced: 2.0, elite: 2.5 },
    },
  },
  {
    label: 'Romanian Deadlift',
    match: /^(barbell )?romanian deadlift$/i,
    skip: /dumbbell|single|smith|landmine/i,
    thresholds: {
      male: { beginner: 0.6, novice: 0.85, intermediate: 1.15, advanced: 1.5, elite: 1.85 },
      female: { beginner: 0.35, novice: 0.55, intermediate: 0.85, advanced: 1.1, elite: 1.4 },
    },
  },
  {
    label: 'Incline Bench',
    match: /\bincline bench press\b|\bincline barbell\b/i,
    skip: /dumbbell|smith|machine/i,
    thresholds: {
      male: { beginner: 0.4, novice: 0.6, intermediate: 0.85, advanced: 1.05, elite: 1.3 },
      female: { beginner: 0.2, novice: 0.4, intermediate: 0.6, advanced: 0.8, elite: 1.0 },
    },
  },
  {
    label: 'Front Squat',
    match: /\bfront squat\b/i,
    skip: /dumbbell|kettlebell|smith|machine/i,
    thresholds: {
      male: { beginner: 0.55, novice: 0.8, intermediate: 1.15, advanced: 1.45, elite: 1.8 },
      female: { beginner: 0.35, novice: 0.55, intermediate: 0.8, advanced: 1.1, elite: 1.35 },
    },
  },
  {
    label: 'Lat Pulldown',
    match: /^lat pulldown$/i,
    skip: /single|reverse|close/i,
    thresholds: {
      male: { beginner: 0.4, novice: 0.55, intermediate: 0.75, advanced: 0.95, elite: 1.15 },
      female: { beginner: 0.25, novice: 0.4, intermediate: 0.55, advanced: 0.7, elite: 0.85 },
    },
  },
];

// Match exercise name to a benchmark category; returns null if no match
function matchBenchmark(exerciseName: string): BenchmarkCategory | null {
  for (const cat of BENCHMARK_CATEGORIES) {
    if (cat.match.test(exerciseName) && (!cat.skip || !cat.skip.test(exerciseName))) {
      return cat;
    }
  }
  return null;
}

function classifyLevel(ratio: number, thresholds: Record<string, number>): string {
  if (ratio >= thresholds.elite) return 'elite';
  if (ratio >= thresholds.advanced) return 'advanced';
  if (ratio >= thresholds.intermediate) return 'intermediate';
  if (ratio >= thresholds.novice) return 'novice';
  return 'beginner';
}

// Query-string validation. Bad input gets a 400 from AJV instead of reaching a
// handler that would NaN/RangeError into a 500 (or, for `weeks`, loop for
// minutes). Fastify coerces numeric strings for `type: integer`. Unknown
// params are stripped (removeAdditional), not rejected, so cache-busters keep
// working. Style follows idParams in lib/http.ts.
const ID_LIST_PATTERN = '^\\s*(\\d{1,15}(\\s*,\\s*\\d{1,15})*)?\\s*$'; // "1,2,3" or "" (web sends ids.join(','))
const DATE_PATTERN = '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$'; // YYYY-MM-DD
const MAX_ID = 2147483647;
const MAX_HEATMAP_WEEKS = 52;

const excludeIdsQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { excludeExerciseIds: { type: 'string', maxLength: 2000, pattern: ID_LIST_PATTERN } },
} as const;
const exerciseProgressionQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    exerciseId: { type: 'integer', minimum: 1, maximum: MAX_ID },
    name: { type: 'string', maxLength: 200 },
    excludeExerciseIds: { type: 'string', maxLength: 2000, pattern: ID_LIST_PATTERN },
  },
} as const;
const exerciseIdsQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { exerciseIds: { type: 'string', maxLength: 2000, pattern: ID_LIST_PATTERN } },
} as const;
const healthTrendsQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    since: { type: 'string', pattern: DATE_PATTERN },
    until: { type: 'string', pattern: DATE_PATTERN },
  },
} as const;
const oneRmHistoryQuery = {
  type: 'object',
  additionalProperties: false,
  required: ['exerciseId'],
  properties: { exerciseId: { type: 'integer', minimum: 1, maximum: MAX_ID } },
} as const;
const calendarQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    year: { type: 'integer', minimum: 1970, maximum: 2200 },
    month: { type: 'integer', minimum: 1, maximum: 12 },
  },
} as const;
const heatmapQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { weeks: { type: 'integer', minimum: 1, maximum: MAX_HEATMAP_WEEKS } },
} as const;
const benchmarksQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { gender: { type: 'string', enum: ['male', 'female'] } },
} as const;

export async function reportRoutes(app: FastifyInstance) {
  // Weekly workout frequency (last 12 weeks)
  app.get<{ Querystring: { excludeExerciseIds?: string } }>('/reports/frequency', { schema: { querystring: excludeIdsQuery } }, async (req) => {
    const excludeIds = parseExcludeIds(req.query.excludeExerciseIds);
    const rows = db.all(sql`
      SELECT
        ${WEEK_START_SQL} as week,
        MIN(w.date) as weekStart,
        COUNT(DISTINCT w.id) as count
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN exercises e ON e.id = we.exercise_id
      WHERE w.date >= date(${localDate()}, '-84 days')
        AND ${STRENGTH_ONLY()} AND ${PERFORMED_EXERCISE()}
        AND ${excludeFilter(excludeIds)}
      GROUP BY ${WEEK_START_SQL}
      ORDER BY week ASC
    `) as { week: string; weekStart: string; count: number }[];

    return { weeks: rows };
  });

  // Volume over time (total kg lifted per workout, last 30 workouts)
  app.get<{ Querystring: { excludeExerciseIds?: string } }>('/reports/volume', { schema: { querystring: excludeIdsQuery } }, async (req) => {
    const excludeIds = parseExcludeIds(req.query.excludeExerciseIds);
    const rows = db.all(sql`
      SELECT
        w.id,
        w.date,
        w.notes,
        COALESCE(SUM(
          CASE WHEN s.is_warmup = 0 THEN ${SET_VOLUME()} ELSE 0 END
        ), 0) as totalVolume,
        COUNT(DISTINCT we.id) as exerciseCount,
        COUNT(s.id) as setCount
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN exercises e ON e.id = we.exercise_id
      LEFT JOIN sets s ON s.workout_exercise_id = we.id AND ${PERFORMED_SET()}
      WHERE ${STRENGTH_ONLY()} AND ${PERFORMED_EXERCISE()}
        AND ${strengthOnlyFilter(excludeIds)}
      GROUP BY w.id
      ORDER BY w.date DESC
      LIMIT 30
    `) as { id: number; date: string; notes: string | null; totalVolume: number; exerciseCount: number; setCount: number }[];

    return { workouts: rows.reverse() };
  });

  // Muscle group distribution (last 30 days)
  app.get<{ Querystring: { excludeExerciseIds?: string } }>('/reports/muscle-distribution', { schema: { querystring: excludeIdsQuery } }, async (req) => {
    const excludeIds = parseExcludeIds(req.query.excludeExerciseIds);

    const rows = db.all(sql`
      SELECT
        e.name as exerciseName,
        COUNT(CASE WHEN s.is_warmup = 0 THEN 1 END) as workingSets
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN exercises e ON e.id = we.exercise_id
      LEFT JOIN sets s ON s.workout_exercise_id = we.id AND ${PERFORMED_SET()}
      WHERE w.date >= date(${localDate()}, '-30 days')
        AND ${STRENGTH_ONLY()}
        AND ${excludeFilter(excludeIds)}
      GROUP BY we.id
    `) as { exerciseName: string; workingSets: number }[];

    const muscleMap: Record<string, number> = {};
    for (const row of rows) {
      const muscles = getMusclesForExercise(row.exerciseName);
      for (const m of muscles) {
        muscleMap[m] = (muscleMap[m] || 0) + row.workingSets;
      }
    }

    const muscles = Object.entries(muscleMap)
      .map(([name, sets]) => ({ name, sets: Math.round(sets * 10) / 10 }))
      // A planned or warm-up-only exercise adds 0; leaving it in draws 0% rows
      // and, when they are all there is, divides the page's total by 0 (NaN%).
      .filter((m) => m.sets > 0)
      .sort((a, b) => b.sets - a.sets);

    return { muscles };
  });

  // Personal records (heaviest working set per exercise + estimated 1RM)
  app.get<{ Querystring: { excludeExerciseIds?: string } }>('/reports/personal-records', { schema: { querystring: excludeIdsQuery } }, async (req) => {
    const excludeIds = parseExcludeIds(req.query.excludeExerciseIds);
    // One row per exercise: the sets at its best weight, ranked best e1RM first,
    // then newest date, then most reps, so repsAtMax / dateAchieved are
    // deterministic (an assisted lift has e1RM 0 on every set, so without the
    // date tiebreak SQLite would pick an arbitrary one of several tied sessions).
    const rows = db.all(sql`
      SELECT exerciseName, maxWeightKg, repsAtMax, dateAchieved, estimated1RmKg
      FROM (
        SELECT
          e.name as exerciseName,
          s.weight_kg as maxWeightKg,
          s.reps as repsAtMax,
          w.date as dateAchieved,
          ${E1RM_SQL} as estimated1RmKg,
          ROW_NUMBER() OVER (
            PARTITION BY e.id
            ORDER BY ${E1RM_SQL} DESC, w.date DESC, s.reps DESC
          ) as rn
        FROM sets s
        JOIN workout_exercises we ON we.id = s.workout_exercise_id
        JOIN exercises e ON e.id = we.exercise_id
        JOIN workouts w ON w.id = we.workout_id
        WHERE s.is_warmup = 0
          AND s.weight_kg <> 0
          AND ${PERFORMED_SET()}
          AND ${STRENGTH_ONLY()}
          AND ${strengthOnlyFilter(excludeIds)}
          AND s.weight_kg = (
            SELECT MAX(s2.weight_kg)
            FROM sets s2
            JOIN workout_exercises we2 ON we2.id = s2.workout_exercise_id
            WHERE we2.exercise_id = we.exercise_id
              AND s2.is_warmup = 0
              AND s2.weight_kg <> 0
              AND ${PERFORMED_SET('s2')}
          )
      )
      WHERE rn = 1
      ORDER BY maxWeightKg DESC, exerciseName ASC
      LIMIT 20
    `) as { exerciseName: string; maxWeightKg: number; repsAtMax: number; dateAchieved: string; estimated1RmKg: number }[];

    return { records: rows };
  });

  // Exercise progression (weight over time for a specific exercise)
  app.get<{ Querystring: { exerciseId?: number; name?: string; excludeExerciseIds?: string } }>(
    '/reports/exercise-progression',
    { schema: { querystring: exerciseProgressionQuery } },
    async (req) => {
      let exerciseId: number | undefined;

      if (req.query.exerciseId !== undefined) {
        exerciseId = req.query.exerciseId;
      } else if (req.query.name) {
        const exercise = await db
          .select()
          .from(schema.exercises)
          .where(eq(schema.exercises.name, req.query.name))
          .get();
        exerciseId = exercise?.id;
      }

      if (!exerciseId) {
        return { dataPoints: [], exerciseName: null };
      }

      const exercise = await db
        .select()
        .from(schema.exercises)
        .where(eq(schema.exercises.id, exerciseId))
        .get();

      // Cardio has no meaningful weight progression (and legacy rows store
      // distance in weight_kg) — never render a weight series for it. See #57.
      // Stretching/mobility moves likewise have no weight progression.
      if (exercise && (CARDIO_PATTERN.test(exercise.name) || MOBILITY_PATTERN.test(exercise.name))) {
        return { exerciseName: exercise.name, dataPoints: [] };
      }

      // Assisted (negative) sets are left out on purpose: see Specs/59.
      const rows = db.all(sql`
        SELECT
          w.date,
          COALESCE(MAX(CASE WHEN s.is_warmup = 0 THEN s.weight_kg END), 0) as maxWeight,
          MAX(CASE WHEN s.is_warmup = 0 THEN s.reps ELSE 0 END) as maxReps,
          SUM(CASE WHEN s.is_warmup = 0 THEN ${SET_VOLUME()} ELSE 0 END) as sessionVolume,
          MAX(CASE WHEN s.is_warmup = 0 AND s.weight_kg > 0 THEN ${E1RM_SQL} ELSE 0 END) as estimated1RmKg
        FROM workouts w
        JOIN workout_exercises we ON we.workout_id = w.id
        JOIN sets s ON s.workout_exercise_id = we.id AND ${PERFORMED_SET()}
        WHERE we.exercise_id = ${exerciseId}
        GROUP BY w.id
        ORDER BY w.date ASC
      `) as { date: string; maxWeight: number; maxReps: number; sessionVolume: number; estimated1RmKg: number }[];

      return { exerciseName: exercise?.name, dataPoints: rows };
    }
  );

  // Batched progression — one GROUP-BY query for many lifts at once, so the
  // Reports gallery loads its ~12 candidate cards in a single round-trip instead
  // of firing a separate /reports/exercise-progression request per exercise
  // (#71). Mirrors the single-exercise route's series; cardio/mobility lifts have
  // no weight progression and resolve to empty dataPoints.
  app.get<{ Querystring: { exerciseIds?: string } }>(
    '/reports/exercise-progression-batch',
    { schema: { querystring: exerciseIdsQuery } },
    async (req) => {
      const ids = parseExcludeIds(req.query.exerciseIds);
      if (ids.length === 0) return { results: [] };

      const named = db.all(sql`
        SELECT id, name FROM exercises WHERE id IN (${sql.raw(ids.join(','))})
      `) as { id: number; name: string }[];
      const nameById = new Map(named.map((r) => [r.id, r.name]));

      // Only weight-bearing lifts get a series (see #57 for the cardio rationale).
      const weightIds = named
        .filter((r) => !CARDIO_PATTERN.test(r.name) && !MOBILITY_PATTERN.test(r.name))
        .map((r) => r.id);

      const pointsByExercise = new Map<number, ExerciseDataPoint[]>();
      if (weightIds.length > 0) {
        // Assisted (negative) sets are left out on purpose: see Specs/59.
        const rows = db.all(sql`
          SELECT
            we.exercise_id as exerciseId,
            w.date,
            COALESCE(MAX(CASE WHEN s.is_warmup = 0 THEN s.weight_kg END), 0) as maxWeight,
            MAX(CASE WHEN s.is_warmup = 0 THEN s.reps ELSE 0 END) as maxReps,
            SUM(CASE WHEN s.is_warmup = 0 THEN ${SET_VOLUME()} ELSE 0 END) as sessionVolume,
            MAX(CASE WHEN s.is_warmup = 0 AND s.weight_kg > 0 THEN ${E1RM_SQL} ELSE 0 END) as estimated1RmKg
          FROM workouts w
          JOIN workout_exercises we ON we.workout_id = w.id
          JOIN sets s ON s.workout_exercise_id = we.id AND ${PERFORMED_SET()}
          WHERE we.exercise_id IN (${sql.raw(weightIds.join(','))})
          GROUP BY we.exercise_id, w.id
          ORDER BY w.date ASC
        `) as ({ exerciseId: number } & ExerciseDataPoint)[];
        for (const { exerciseId, ...point } of rows) {
          const list = pointsByExercise.get(exerciseId);
          if (list) list.push(point);
          else pointsByExercise.set(exerciseId, [point]);
        }
      }

      // Preserve the requested order; unknown/cardio/mobility ids resolve empty.
      const results = ids.map((id) => ({
        exerciseId: id,
        exerciseName: nameById.get(id) ?? null,
        dataPoints: pointsByExercise.get(id) ?? [],
      }));
      return { results };
    }
  );

  // Exercise list for progression picker
  app.get<{ Querystring: { excludeExerciseIds?: string } }>('/reports/exercises-with-history', { schema: { querystring: excludeIdsQuery } }, async (req) => {
    const excludeIds = parseExcludeIds(req.query.excludeExerciseIds);
    const rows = db.all(sql`
      SELECT DISTINCT e.id, e.name,
        COUNT(DISTINCT w.id) as workoutCount,
        COUNT(DISTINCT CASE WHEN w.date >= date(${localDate()}, '-56 days') THEN w.id END) as recentCount
      FROM exercises e
      JOIN workout_exercises we ON we.exercise_id = e.id
      JOIN workouts w ON w.id = we.workout_id
      WHERE ${STRENGTH_ONLY()} AND ${PERFORMED_EXERCISE()}
        AND ${strengthOnlyFilter(excludeIds)}
      GROUP BY e.id
      HAVING workoutCount >= 2
      ORDER BY recentCount DESC, workoutCount DESC
    `) as { id: number; name: string; workoutCount: number; recentCount: number }[];

    return { exercises: rows };
  });

  // Health trends (weight, steps, HRV, resting HR, sleep over time)
  app.get<{ Querystring: { since?: string; until?: string } }>('/reports/health-trends', { schema: { querystring: healthTrendsQuery } }, async (req) => {
    const until = req.query.until || localDate();
    const since = req.query.since || addDays(localDate(), -90);

    const rows = db.all(sql`
      SELECT *
      FROM health_snapshots
      WHERE date >= ${since} AND date <= ${until}
      ORDER BY date ASC
    `) as {
      id: number;
      date: string;
      resting_hr: number | null;
      hrv: number | null;
      sleep_hours: number | null;
      calories: number | null;
      protein_g: number | null;
      steps: number | null;
      body_weight_kg: number | null;
    }[];

    return {
      snapshots: rows.map((r) => ({
        date: r.date,
        restingHr: r.resting_hr,
        hrv: r.hrv,
        sleepHours: r.sleep_hours,
        calories: r.calories,
        proteinG: r.protein_g,
        steps: r.steps,
        bodyWeightKg: r.body_weight_kg,
      })),
    };
  });

  // Exercise 1RM history over time
  app.get<{ Querystring: { exerciseId: number } }>('/reports/exercise-1rm-history', { schema: { querystring: oneRmHistoryQuery } }, async (req) => {
    const exerciseId = req.query.exerciseId;

    const exercise = await db
      .select()
      .from(schema.exercises)
      .where(eq(schema.exercises.id, exerciseId))
      .get();

    // Cardio has no weight-based 1RM (legacy rows store distance in weight_kg);
    // stretching/mobility moves likewise have no 1RM.
    if (exercise && (CARDIO_PATTERN.test(exercise.name) || MOBILITY_PATTERN.test(exercise.name))) {
      return { exerciseName: exercise.name, dataPoints: [] };
    }

    // Assisted (negative) sets are left out on purpose: see Specs/59.
    const rows = db.all(sql`
      SELECT
        w.date,
        MAX(CASE WHEN s.is_warmup = 0 AND s.weight_kg > 0
          THEN ${E1RM_SQL} ELSE 0 END) as estimated1RmKg
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN sets s ON s.workout_exercise_id = we.id AND ${PERFORMED_SET()}
      WHERE we.exercise_id = ${exerciseId}
      GROUP BY w.id
      HAVING estimated1RmKg > 0
      ORDER BY w.date ASC
    `) as { date: string; estimated1RmKg: number }[];

    return { exerciseName: exercise?.name, dataPoints: rows };
  });

  // Workout calendar heatmap (month view)
  app.get<{ Querystring: { year?: number; month?: number } }>('/reports/calendar', { schema: { querystring: calendarQuery } }, async (req) => {
    const [nowYear, nowMonth] = localDate().split('-').map(Number);
    const year = req.query.year ?? nowYear;
    const month = req.query.month ?? nowMonth;
    const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDate = `${year}-${String(month).padStart(2, '0')}-31`;

    const rows = db.all(sql`
      SELECT
        w.date,
        COUNT(DISTINCT w.id) as workoutCount,
        json_group_array(DISTINCT e.primary_muscles) as muscleGroups,
        COUNT(CASE WHEN s.is_warmup = 0 THEN 1 END) as totalSets
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN exercises e ON e.id = we.exercise_id
      LEFT JOIN sets s ON s.workout_exercise_id = we.id AND ${PERFORMED_SET()}
      WHERE w.date >= ${startDate} AND w.date <= ${endDate}
        AND ${STRENGTH_ONLY()} AND ${PERFORMED_EXERCISE()}
      GROUP BY w.date
      ORDER BY w.date ASC
    `) as { date: string; workoutCount: number; muscleGroups: string | null; totalSets: number }[];

    return {
      year,
      month,
      days: rows.map(r => ({
        date: r.date,
        workoutCount: r.workoutCount,
        totalSets: r.totalSets,
        primaryMuscles: [...new Set(calendarMuscles(r.muscleGroups))],
      })),
    };
  });

  // Body part volume heatmap (weekly grid)
  app.get<{ Querystring: { weeks?: number } }>('/reports/volume-heatmap', { schema: { querystring: heatmapQuery } }, async (req) => {
    const weeks = req.query.weeks ?? 4;
    const todayStr = localDate();
    const sinceStr = addDays(todayStr, -weeks * 7);

    const rows = db.all(sql`
      SELECT
        w.date,
        e.name as exerciseName,
        COUNT(CASE WHEN s.is_warmup = 0 THEN 1 END) as workingSets
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN exercises e ON e.id = we.exercise_id
      LEFT JOIN sets s ON s.workout_exercise_id = we.id AND ${PERFORMED_SET()}
      WHERE w.date >= ${sinceStr} AND ${STRENGTH_ONLY()}
      GROUP BY w.date, we.exercise_id
    `) as { date: string; exerciseName: string; workingSets: number }[];

    const MUSCLES = ['chest', 'shoulders', 'triceps', 'back', 'biceps', 'quads', 'hamstrings', 'glutes', 'calves', 'core'];

    // Build day-muscle map using regex-based muscle detection
    const dayMap: Record<string, Record<string, number>> = {};
    for (const row of rows) {
      if (!dayMap[row.date]) dayMap[row.date] = {};
      const muscles = getMusclesForExercise(row.exerciseName);
      for (const m of muscles) {
        if (MUSCLES.includes(m)) {
          dayMap[row.date][m] = (dayMap[row.date][m] || 0) + row.workingSets;
        }
      }
    }

    // Group into weeks (Mon-Sun)
    const weekBuckets: { weekStart: string; days: { date: string; muscles: Record<string, number> }[] }[] = [];
    const allDates = Object.keys(dayMap).sort();

    // Generate all dates in range
    for (let dateStr = sinceStr; dateStr <= todayStr; dateStr = addDays(dateStr, 1)) {
      const weekStart = mondayOf(dateStr);

      let bucket = weekBuckets.find(w => w.weekStart === weekStart);
      if (!bucket) {
        bucket = { weekStart, days: [] };
        weekBuckets.push(bucket);
      }

      const muscleData: Record<string, number> = {};
      for (const m of MUSCLES) muscleData[m] = dayMap[dateStr]?.[m] || 0;
      bucket.days.push({ date: dateStr, muscles: muscleData });
    }

    return { muscles: MUSCLES, weeks: weekBuckets.sort((a, b) => a.weekStart.localeCompare(b.weekStart)) };
  });

  // Strength benchmarks
  app.get<{ Querystring: { gender?: 'male' | 'female' } }>('/reports/benchmarks', { schema: { querystring: benchmarksQuery } }, async (req) => {
    const gender = req.query.gender ?? 'male';

    // Get latest body weight
    const bwRow = db.all(sql`
      SELECT body_weight_kg FROM health_snapshots
      WHERE body_weight_kg IS NOT NULL
      ORDER BY date DESC LIMIT 1
    `) as { body_weight_kg: number }[];
    const bodyWeightKg = bwRow[0]?.body_weight_kg;
    if (!bodyWeightKg) return { bodyWeightKg: null, exercises: [] };

    // Get best estimated 1RM per exercise
    // Assisted (negative) sets are left out on purpose: see Specs/59.
    const rows = db.all(sql`
      SELECT
        e.id,
        e.name,
        MAX(${E1RM_SQL}) as estimated1RmKg
      FROM sets s
      JOIN workout_exercises we ON we.id = s.workout_exercise_id
      JOIN exercises e ON e.id = we.exercise_id
      WHERE s.is_warmup = 0 AND s.weight_kg > 0 AND ${PERFORMED_SET()} AND ${STRENGTH_ONLY()}
        AND ${strengthOnlyFilter()}
      GROUP BY e.id
    `) as { id: number; name: string; estimated1RmKg: number }[];

    // Map each benchmark category to the best matching exercise
    const bestPerCategory = new Map<string, {
      name: string;
      estimated1RmKg: number;
      ratio: number;
      level: string;
      label: string;
      thresholds: Record<string, number>;
    }>();

    for (const row of rows) {
      const cat = matchBenchmark(row.name);
      if (!cat) continue;
      const thresholds = cat.thresholds[gender];
      const ratio = row.estimated1RmKg / bodyWeightKg;
      const existing = bestPerCategory.get(cat.label);
      // Keep the exercise with the highest 1RM per category
      if (!existing || row.estimated1RmKg > existing.estimated1RmKg) {
        bestPerCategory.set(cat.label, {
          name: row.name,
          estimated1RmKg: row.estimated1RmKg,
          ratio: Math.round(ratio * 100) / 100,
          level: classifyLevel(ratio, thresholds),
          label: cat.label,
          thresholds,
        });
      }
    }

    const exercises = [...bestPerCategory.values()].sort((a, b) => b.ratio - a.ratio);
    return { bodyWeightKg, exercises };
  });

  // Summary stats
  app.get<{ Querystring: { excludeExerciseIds?: string } }>('/reports/summary', { schema: { querystring: excludeIdsQuery } }, async (req) => {
    const excludeIds = parseExcludeIds(req.query.excludeExerciseIds);
    const totalWorkouts = db.all(sql`
      SELECT COUNT(DISTINCT w.id) as count
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN exercises e ON e.id = we.exercise_id
      WHERE ${STRENGTH_ONLY()} AND ${PERFORMED_EXERCISE()}
        AND ${excludeFilter(excludeIds)}
    `) as { count: number }[];

    const totalSets = db.all(sql`
      SELECT COUNT(*) as count
      FROM sets s
      JOIN workout_exercises we ON we.id = s.workout_exercise_id
      JOIN exercises e ON e.id = we.exercise_id
      WHERE s.is_warmup = 0 AND ${PERFORMED_SET()} AND ${STRENGTH_ONLY()}
        AND ${excludeFilter(excludeIds)}
    `) as { count: number }[];

    // Volume is weight-based, so exclude cardio (legacy rows store distance in
    // weight_kg and would massively inflate the lbs total — see #57).
    const totalVolume = db.all(sql`
      SELECT COALESCE(SUM(${SET_VOLUME()}), 0) as total
      FROM sets s
      JOIN workout_exercises we ON we.id = s.workout_exercise_id
      JOIN exercises e ON e.id = we.exercise_id
      WHERE s.is_warmup = 0 AND ${PERFORMED_SET()} AND ${STRENGTH_ONLY()}
        AND ${strengthOnlyFilter(excludeIds)}
    `) as { total: number }[];

    // Current streak: workout days in a row with at most 2 rest days between
    // them; alive while the last workout was at most 2 days ago (today,
    // yesterday or 2 days ago). Pinned by calendar-rollups.test.ts.
    const workoutDates = db.all(sql`
      SELECT DISTINCT w.date
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN exercises e ON e.id = we.exercise_id
      WHERE ${STRENGTH_ONLY()} AND ${PERFORMED_EXERCISE()}
        AND ${excludeFilter(excludeIds)}
      ORDER BY w.date DESC
    `) as { date: string }[];

    let streak = 0;
    if (workoutDates.length > 0) {
      let checkDate = localDate();
      let i = 0;

      while (i < workoutDates.length) {
        const wDate = workoutDates[i].date.slice(0, 10);

        if (daysBetween(wDate, checkDate) <= 2) {
          streak++;
          checkDate = addDays(wDate, -1);
          i++;
        } else {
          break;
        }
      }
    }

    // Workouts this week
    const thisWeek = db.all(sql`
      SELECT COUNT(DISTINCT w.id) as count
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN exercises e ON e.id = we.exercise_id
      WHERE w.date >= ${mondayOf(localDate())}
        AND ${STRENGTH_ONLY()} AND ${PERFORMED_EXERCISE()}
        AND ${excludeFilter(excludeIds)}
    `) as { count: number }[];

    // Workouts this month
    const thisMonth = db.all(sql`
      SELECT COUNT(DISTINCT w.id) as count
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN exercises e ON e.id = we.exercise_id
      WHERE w.date >= date(${localDate()}, 'start of month')
        AND ${STRENGTH_ONLY()} AND ${PERFORMED_EXERCISE()}
        AND ${excludeFilter(excludeIds)}
    `) as { count: number }[];

    return {
      totalWorkouts: totalWorkouts[0]?.count || 0,
      totalWorkingSets: totalSets[0]?.count || 0,
      totalVolumeKg: Math.round(totalVolume[0]?.total || 0),
      currentStreak: streak,
      workoutsThisWeek: thisWeek[0]?.count || 0,
      workoutsThisMonth: thisMonth[0]?.count || 0,
    };
  });
}
