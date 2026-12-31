import { FastifyInstance } from 'fastify';
import { parse } from 'csv-parse/sync';
import { CARDIO_PATTERN } from 'fitlocal-shared';
import { eq } from 'drizzle-orm';
import { db, schema } from '../db.js';
import { importObsidianWorkout } from '../lib/obsidian-import-db.js';
import { isCalendarDate } from '../lib/dates.js';
import { cardioMinutesFromSeconds } from '../lib/cardio-minutes.js';

interface FitbodRow {
  Date: string;
  Exercise: string;
  Reps: string;
  'Weight(kg)': string;
  'Duration(s)': string;
  'Distance(m)': string;
  Incline: string;
  Resistance: string;
  isWarmup: string;
  Note: string;
  // The CSV also has a `multiplier` column. It is not imported on purpose:
  // imported sets keep the `sets.multiplier` default of 1.
}

function shouldSkip(row: FitbodRow): boolean {
  const name = row.Exercise.toLowerCase();
  const weight = parseFloat(row['Weight(kg)']) || 0;
  const reps = parseInt(row.Reps) || 0;
  const duration = parseFloat(row['Duration(s)']) || 0;

  // Skip foam roll / stretch exercises (zero weight, zero reps with duration)
  if ((name.includes('foam roll') || name.includes('stretch')) && weight === 0 && reps === 0 && duration > 0) {
    return true;
  }
  return false;
}

export async function importRoutes(app: FastifyInstance) {
  app.post('/import/fitbod', async (req, reply) => {
    const csvData = req.body as string;

    const notFitbod = () =>
      reply.status(400).send({ error: "This doesn't look like a Fitbod CSV export" });

    let records: FitbodRow[];
    let header: string[] = [];
    try {
      records = parse(csvData, {
        columns: (cols: string[]) => {
          header = cols;
          return cols;
        },
        skip_empty_lines: true,
        trim: true,
        bom: true,
      });
    } catch {
      return notFitbod();
    }
    // A completely empty file has no header and imports nothing, as before.
    if (header.length > 0 && !(header.includes('Date') && header.includes('Exercise'))) {
      return notFitbod();
    }

    // Group rows by date
    const byDate = new Map<string, FitbodRow[]>();
    // Rows whose date is not a real YYYY-MM-DD day are left out and reported,
    // never stored under a date no reader can match.
    let rowsSkippedInvalidDate = 0;
    const invalidDates = new Set<string>();
    for (const row of records) {
      if (shouldSkip(row)) continue;
      const date = (row.Date ?? '').split(' ')[0]; // date part only; a UTC offset is ignored on purpose, see import.fitbod.test.ts
      if (!isCalendarDate(date)) {
        rowsSkippedInvalidDate++;
        if (invalidDates.size < 20) invalidDates.add(date);
        continue;
      }
      if (!byDate.has(date)) byDate.set(date, []);
      byDate.get(date)!.push(row);
    }

    // Pre-cache all exercises to avoid N+1 lookups
    const allExercises = db.select().from(schema.exercises).all();
    const exerciseMap = new Map(allExercises.map(e => [e.name, e]));

    let workoutsCreated = 0;
    let workoutsSkipped = 0;
    let setsCreated = 0;

    // Wrap entire import in a single transaction for performance
    db.transaction((tx) => {
      for (const [date, rows] of byDate) {
        // Skip if a workout already exists for this date (idempotent import)
        const existing = tx
          .select()
          .from(schema.workouts)
          .where(eq(schema.workouts.date, date))
          .get();

        if (existing) {
          workoutsSkipped++;
          continue;
        }

        // Create workout
        const workout = tx.insert(schema.workouts).values({ date }).returning().get();
        workoutsCreated++;

        // Group rows by exercise name to create workout_exercises
        const byExercise = new Map<string, FitbodRow[]>();
        for (const row of rows) {
          if (!byExercise.has(row.Exercise)) byExercise.set(row.Exercise, []);
          byExercise.get(row.Exercise)!.push(row);
        }

        let order = 0;
        for (const [exerciseName, exerciseRows] of byExercise) {
          // Find or create exercise using pre-cached map
          let exercise = exerciseMap.get(exerciseName);
          if (!exercise) {
            exercise = tx.insert(schema.exercises).values({ name: exerciseName }).returning().get();
            exerciseMap.set(exerciseName, exercise);
          }

          // Create workout_exercise
          const we = tx
            .insert(schema.workoutExercises)
            .values({
              workoutId: workout.id,
              exerciseId: exercise.id,
              displayOrder: order++,
            })
            .returning()
            .get();

          // Create sets
          for (const row of exerciseRows) {
            const reps = parseInt(row.Reps) || null;
            const weightKg = parseFloat(row['Weight(kg)']) || null;
            const duration = parseFloat(row['Duration(s)']) || null;
            const distance = parseFloat(row['Distance(m)']);
            const resistance = parseFloat(row.Resistance);
            const isWarmup = row.isWarmup === '1' || row.isWarmup?.toLowerCase() === 'true';
            const durationSeconds = !reps && duration ? Math.round(duration) : null;
            // Cardio convention: reps holds minutes (routes/workout-sessions.ts).
            const cardioReps =
              !reps && duration && duration > 0 && CARDIO_PATTERN.test(exerciseName)
                ? cardioMinutesFromSeconds(duration)
                : null;

            tx.insert(schema.sets)
              .values({
                workoutExerciseId: we.id,
                reps: reps ?? cardioReps,
                weightKg,
                isWarmup,
                durationSeconds,
                distanceMeters: distance > 0 ? distance : null,
                resistance: resistance > 0 ? resistance : null,
                // An import records work that was done (lib/performed-sets.ts).
                completed: true,
              })
              .run();
            setsCreated++;
          }
        }
      }
    });

    return reply.status(201).send({
      message: 'Import complete',
      workoutsCreated,
      workoutsSkipped,
      setsCreated,
      rowsSkippedInvalidDate,
      invalidDates: [...invalidDates], // distinct values, at most 20
    });
  });

  app.post('/import/obsidian', async (req, reply) => {
    const text = req.body as string;

    let result;
    try {
      result = importObsidianWorkout(db, text);
    } catch (err) {
      if (err instanceof Error && err.message === 'NO_DATE') {
        return reply
          .status(400)
          .send({ error: 'Workout block has no parseable date (expected YYYY-MM-DD).' });
      }
      throw err;
    }

    return reply.status(201).send({ message: 'Import complete', ...result });
  });
}
