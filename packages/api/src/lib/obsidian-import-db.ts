/**
 * DB writer for the Obsidian import endpoint (#35 part 2). Parses an Obsidian-
 * format workout block with the shared `parseObsidianWorkout`, then writes one
 * workout + its exercises + sets in a single transaction.
 *
 * Lives in lib/ (not the route file) so it can be unit-tested against an
 * in-memory db: the route's runtime `db` is imported here as a TYPE only
 * (`import type`), so loading this module never opens the live fitlocal.db.
 *
 * Unit boundary (CLAUDE.md rule): the parser emits lbs / miles / minutes and
 * RIR; the DB stores kg / meters / seconds and effort as `rpe`, where
 * `rpe = 10 - RIR` (the same mapping the log, edit and summary screens use).
 * Convert here, at the boundary: "2 reps in reserve" is stored as rpe 8.
 */
import { eq } from 'drizzle-orm';
import { parseObsidianWorkout, lbsToKg, milesToMeters, CARDIO_PATTERN } from 'fitlocal-shared';
import * as schema from '../schema/index.js';
import type { db } from '../db.js';
import { cardioMinutesFromSeconds } from './cardio-minutes.js';

export interface ObsidianImportResult {
  workoutsCreated: number;
  workoutsSkipped: number;
  setsCreated: number;
}

/**
 * Throws Error('NO_DATE') when the block has no parseable date — the route
 * surfaces that as a 400 and nothing is written. Idempotent per date: a second
 * import of the same date is skipped.
 */
export function importObsidianWorkout(database: typeof db, text: string): ObsidianImportResult {
  const parsed = parseObsidianWorkout(text);
  if (parsed.date === null) {
    throw new Error('NO_DATE');
  }
  const date = parsed.date;

  // Pre-cache all exercises to avoid N+1 lookups (mirrors the fitbod importer).
  const exerciseMap = new Map(
    database.select().from(schema.exercises).all().map((e) => [e.name, e])
  );

  let workoutsCreated = 0;
  let workoutsSkipped = 0;
  let setsCreated = 0;

  database.transaction((tx) => {
    // Skip if a workout already exists for this date (idempotent import).
    const existing = tx
      .select()
      .from(schema.workouts)
      .where(eq(schema.workouts.date, date))
      .get();
    if (existing) {
      workoutsSkipped++;
      return;
    }

    const workout = tx
      .insert(schema.workouts)
      .values({ date, notes: parsed.notes })
      .returning()
      .get();
    workoutsCreated++;

    let order = 0;
    for (const parsedExercise of parsed.exercises) {
      // Find or create exercise using the pre-cached map.
      let exercise = exerciseMap.get(parsedExercise.name);
      if (!exercise) {
        exercise = tx
          .insert(schema.exercises)
          .values({ name: parsedExercise.name })
          .returning()
          .get();
        exerciseMap.set(parsedExercise.name, exercise);
      }

      const we = tx
        .insert(schema.workoutExercises)
        .values({
          workoutId: workout.id,
          exerciseId: exercise.id,
          displayOrder: order++,
        })
        .returning()
        .get();

      const isCardio = CARDIO_PATTERN.test(parsedExercise.name);
      for (const set of parsedExercise.sets) {
        const durationSeconds =
          set.durationMin !== undefined ? Math.round(set.durationMin * 60) : null;
        // Cardio convention: reps holds minutes (routes/workout-sessions.ts).
        const reps =
          set.reps ??
          (isCardio && durationSeconds !== null && durationSeconds > 0
            ? cardioMinutesFromSeconds(durationSeconds)
            : null);
        tx.insert(schema.sets)
          .values({
            workoutExerciseId: we.id,
            reps,
            weightKg: set.weightLbs !== undefined ? lbsToKg(set.weightLbs) : null,
            isWarmup: set.isWarmup ?? false,
            rpe: set.rir !== undefined ? Math.max(0, 10 - set.rir) : null,
            durationSeconds,
            distanceMeters:
              set.distanceMi !== undefined ? milesToMeters(set.distanceMi) : null,
            // An import records work that was done (lib/performed-sets.ts).
            completed: true,
          })
          .run();
        setsCreated++;
      }
    }
  });

  return { workoutsCreated, workoutsSkipped, setsCreated };
}
