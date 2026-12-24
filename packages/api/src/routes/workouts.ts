import { FastifyInstance } from 'fastify';
import { eq, desc, sql } from 'drizzle-orm';
import { db, schema } from '../db.js';
import { startedAtForNewWorkout, touchWorkoutEnd, dropStaleEndedAt } from '../lib/session-window.js';
import { idParams } from '../lib/http.js';
import { likeContains } from '../lib/sql-like.js';
import { parseStringList } from '../lib/json-list.js';
import { isCalendarDate } from '../lib/dates.js';
import { CARDIO_PATTERN } from 'fitlocal-shared';
import { PERFORMED_SET } from '../lib/performed-sets.js';
import { backlogWorkoutBody, saveBacklogWorkout, type BacklogBody } from '../lib/backlog.js';

// Runtime validation (#82) — see routes/sets.ts for the conventions.
// additionalProperties: false strips unknown keys (incl. id / parent ids).

// A workout date is the user's calendar day as YYYY-MM-DD; every reader
// compares it as text. The pattern also rejects null: Fastify's AJV coerces
// null to "" for a plain `type: 'string'`, which used to be stored.
const workoutDate = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;
const BAD_DATE = { error: 'Validation failed', details: ['body/date must be a real calendar date (YYYY-MM-DD)'] };
const createWorkoutBody = {
  type: 'object',
  additionalProperties: false,
  required: ['date'],
  properties: {
    date: workoutDate,
    locationProfile: { type: ['string', 'null'] },
    notes: { type: ['string', 'null'] },
  },
} as const;

const startWorkoutBody = {
  type: 'object',
  additionalProperties: false,
  required: ['date', 'exercises'],
  properties: {
    date: workoutDate,
    notes: { type: ['string', 'null'] },
    locationProfile: { type: ['string', 'null'] },
    exercises: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['exerciseId', 'displayOrder', 'sets'],
        properties: {
          exerciseId: { type: 'integer' },
          displayOrder: { type: 'integer' },
          supersetGroup: { type: ['integer', 'null'] },
          sets: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['reps', 'weightKg'],
              properties: {
                reps: { type: 'integer', minimum: 0 },
                weightKg: { type: 'number' },
                isWarmup: { type: ['boolean', 'null'] },
              },
            },
          },
        },
      },
    },
  },
} as const;

// date stays non-null: the column is NOT NULL, so null must fail as a 400.
const updateWorkoutBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    date: workoutDate,
    locationProfile: { type: ['string', 'null'] },
    notes: { type: ['string', 'null'] },
    // The log page's effort buttons are 1-10; /training-load scales volume by effort / 5.
    effortRating: { type: ['integer', 'null'], minimum: 1, maximum: 10 },
    startedAt: { type: ['string', 'null'] },
    endedAt: { type: ['string', 'null'] },
  },
} as const;

const addWorkoutExerciseBody = {
  type: 'object',
  additionalProperties: false,
  required: ['exerciseId'],
  properties: {
    exerciseId: { type: 'integer' },
    displayOrder: { type: ['integer', 'null'] },
    supersetGroup: { type: ['integer', 'null'] },
    swapReason: { type: ['string', 'null'] },
    // Optional atomic extras: create the sets in the same transaction, and/or
    // delete the workout_exercise being swapped out (must be in this workout).
    sets: {
      type: 'array',
      maxItems: 20,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          reps: { type: ['integer', 'null'], minimum: 0 },
          weightKg: { type: ['number', 'null'] },
        },
      },
    },
    replaceWorkoutExerciseId: { type: 'integer' },
  },
} as const;

const bulkDeleteWorkoutsBody = {
  type: 'object',
  additionalProperties: false,
  required: ['ids'],
  properties: {
    ids: { type: 'array', minItems: 1, items: { type: 'integer' } },
  },
} as const;

const createWorkoutExerciseBody = {
  type: 'object',
  additionalProperties: false,
  required: ['workoutId', 'exerciseId'],
  properties: {
    workoutId: { type: 'integer' },
    exerciseId: { type: 'integer' },
    displayOrder: { type: ['integer', 'null'] },
    supersetGroup: { type: ['integer', 'null'] },
  },
} as const;

const createSetForExerciseBody = {
  type: 'object',
  additionalProperties: false,
  properties: {
    reps: { type: ['integer', 'null'], minimum: 0 },
    weightKg: { type: ['number', 'null'] },
    isWarmup: { type: ['boolean', 'null'] },
    multiplier: { type: ['number', 'null'] },
    // The history edit page adds sets to a workout that already happened, so it
    // sends completed: true. The live log page omits it (a new set starts unticked).
    completed: { type: ['boolean', 'null'] },
  },
} as const;

// Unknown keys (cache-busters like ?_=123) are left alone: no additionalProperties.
// Fastify coerces the query strings to integers, so a handler never sees NaN.
// Anything that is not a whole number in range (abc, 1.5, empty, repeated) is a 400.
const listWorkoutsQuery = {
  type: 'object',
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
    offset: { type: 'integer', minimum: 0, default: 0 },
    detail: { type: 'string' },
    exerciseName: { type: 'string' },
  },
} as const;

export async function workoutRoutes(app: FastifyInstance) {
  // List all workouts with exercise/set counts
  app.get<{ Querystring: { detail?: string; limit: number; offset: number; exerciseName?: string } }>('/workouts', { schema: { querystring: listWorkoutsQuery } }, async (req) => {
    const { limit, offset } = req.query;
    const exerciseNameFilter = req.query.exerciseName?.trim();

    let workoutIds: number[] | null = null;

    // If exerciseName filter is provided, find matching workout IDs
    if (exerciseNameFilter) {
      const matchingRows = db.all<{ workout_id: number }>(sql`
        SELECT DISTINCT we.workout_id
        FROM workout_exercises we
        JOIN exercises e ON we.exercise_id = e.id
        WHERE e.name LIKE ${likeContains(exerciseNameFilter)} ESCAPE '\\'
      `);
      workoutIds = matchingRows.map(r => r.workout_id);
      if (workoutIds.length === 0) return [];
    }

    let workouts;
    if (workoutIds) {
      workouts = await db.select().from(schema.workouts)
        .where(sql`${schema.workouts.id} IN (${sql.join(workoutIds.map(id => sql`${id}`), sql`, `)})`)
        .orderBy(desc(schema.workouts.date), desc(schema.workouts.id))
        .limit(limit)
        .offset(offset);
    } else {
      workouts = await db.select().from(schema.workouts)
        .orderBy(desc(schema.workouts.date), desc(schema.workouts.id))
        .limit(limit)
        .offset(offset);
    }

    if (workouts.length === 0) return [];

    const wIds = workouts.map(w => w.id);

    // Single query for exercise + set counts
    // setCount lists everything planned or done; completedSetCount is what was
    // actually performed (0 with sets present = a plan that was never lifted).
    const countRows = db.all<{ workout_id: number; exercise_count: number; set_count: number; completed_set_count: number }>(sql`
      SELECT we.workout_id,
        COUNT(DISTINCT we.id) as exercise_count,
        COUNT(s.id) as set_count,
        COUNT(CASE WHEN ${PERFORMED_SET()} THEN 1 END) as completed_set_count
      FROM workout_exercises we
      LEFT JOIN sets s ON s.workout_exercise_id = we.id
      WHERE we.workout_id IN (${sql.join(wIds.map(id => sql`${id}`), sql`, `)})
      GROUP BY we.workout_id
    `);
    const countMap = new Map(countRows.map(r => [r.workout_id, r]));

    // Optional: exercise names for detail mode
    let nameMap = new Map<number, string[]>();
    if (req.query.detail === 'true') {
      const nameRows = db.all<{ workout_id: number; names: string }>(sql`
        SELECT we.workout_id, GROUP_CONCAT(e.name, '||') as names
        FROM workout_exercises we
        JOIN exercises e ON we.exercise_id = e.id
        WHERE we.workout_id IN (${sql.join(wIds.map(id => sql`${id}`), sql`, `)})
        GROUP BY we.workout_id
      `);
      nameMap = new Map(nameRows.map(r => [r.workout_id, r.names ? r.names.split('||') : []]));
    }

    return workouts.map(w => {
      const counts = countMap.get(w.id);
      return {
        ...w,
        exerciseCount: counts?.exercise_count ?? 0,
        setCount: counts?.set_count ?? 0,
        completedSetCount: counts?.completed_set_count ?? 0,
        ...(req.query.detail === 'true' ? { exerciseNames: nameMap.get(w.id) ?? [] } : {}),
      };
    });
  });

  // Get single workout with exercises and sets
  app.get<{ Params: { id: string } }>('/workouts/:id', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const workout = await db.select().from(schema.workouts).where(eq(schema.workouts.id, id)).get();
    if (!workout) return reply.status(404).send({ error: 'Not found' });

    // Single JOIN query for all exercises + sets
    const rows = db.all<{
      we_id: number; exercise_id: number; display_order: number; superset_group: number | null;
      ex_name: string; ex_rest_seconds: number | null; ex_image_url: string | null;
      ex_primary_muscles: string | null; ex_secondary_muscles: string | null; ex_equipment: string | null;
      set_id: number | null; set_reps: number | null; set_weight_kg: number | null;
      set_is_warmup: number | null; set_rpe: number | null; set_multiplier: number | null;
      set_duration_seconds: number | null; set_distance_meters: number | null;
      set_resistance: number | null; set_completed: number | null;
      set_external_id: string | null; set_source: string | null; set_energy_kcal: number | null;
    }>(sql`
      SELECT
        we.id as we_id, we.exercise_id, we.display_order, we.superset_group,
        e.name as ex_name, e.rest_seconds as ex_rest_seconds, e.image_url as ex_image_url,
        e.primary_muscles as ex_primary_muscles, e.secondary_muscles as ex_secondary_muscles,
        e.equipment as ex_equipment,
        s.id as set_id, s.reps as set_reps, s.weight_kg as set_weight_kg,
        s.is_warmup as set_is_warmup, s.rpe as set_rpe, s.multiplier as set_multiplier,
        s.duration_seconds as set_duration_seconds,
        s.distance_meters as set_distance_meters, s.resistance as set_resistance,
        s.completed as set_completed,
        s.external_id as set_external_id, s.source as set_source, s.energy_kcal as set_energy_kcal
      FROM workout_exercises we
      JOIN exercises e ON we.exercise_id = e.id
      LEFT JOIN sets s ON s.workout_exercise_id = we.id
      WHERE we.workout_id = ${id}
      ORDER BY we.display_order, s.id
    `);

    // Group flat rows into nested structure
    const exerciseMap = new Map<number, any>();
    for (const r of rows) {
      if (!exerciseMap.has(r.we_id)) {
        exerciseMap.set(r.we_id, {
          id: r.we_id,
          workoutId: id,
          exerciseId: r.exercise_id,
          displayOrder: r.display_order,
          supersetGroup: r.superset_group,
          exercise: {
            id: r.exercise_id,
            name: r.ex_name,
            restSeconds: r.ex_rest_seconds,
            imageUrl: r.ex_image_url,
            primaryMuscles: parseStringList(r.ex_primary_muscles),
            secondaryMuscles: parseStringList(r.ex_secondary_muscles),
            equipment: parseStringList(r.ex_equipment),
          },
          sets: [],
          restSeconds: r.ex_rest_seconds ?? 60,
        });
      }
      if (r.set_id != null) {
        exerciseMap.get(r.we_id)!.sets.push({
          id: r.set_id,
          workoutExerciseId: r.we_id,
          reps: r.set_reps,
          weightKg: r.set_weight_kg,
          isWarmup: r.set_is_warmup,
          rpe: r.set_rpe,
          multiplier: r.set_multiplier,
          durationSeconds: r.set_duration_seconds,
          distanceMeters: r.set_distance_meters,
          resistance: r.set_resistance,
          completed: !!r.set_completed,
          // Apple cardio ingest (#93) — NULL for manual sets.
          externalId: r.set_external_id,
          source: r.set_source,
          energyKcal: r.set_energy_kcal,
          splits: [],
        });
      }
    }

    // Attach per-set splits (Apple cardio, #93). Ordered by split_index so the
    // last (possibly partial) mile stays last. Grouped by set_id into each set.
    const allSetIds = Array.from(exerciseMap.values()).flatMap((e: any) => e.sets.map((s: any) => s.id as number));
    if (allSetIds.length > 0) {
      const splitRows = db.all<{
        set_id: number; split_index: number; distance_meters: number; duration_seconds: number; avg_hr: number | null;
      }>(sql`
        SELECT set_id, split_index, distance_meters, duration_seconds, avg_hr
        FROM set_splits
        WHERE set_id IN (${sql.join(allSetIds.map((sid) => sql`${sid}`), sql`, `)})
        ORDER BY set_id, split_index ASC
      `);
      const splitsBySet = new Map<number, { splitIndex: number; distanceMeters: number; durationSeconds: number; avgHr: number | null }[]>();
      for (const r of splitRows) {
        if (!splitsBySet.has(r.set_id)) splitsBySet.set(r.set_id, []);
        splitsBySet.get(r.set_id)!.push({
          splitIndex: r.split_index,
          distanceMeters: r.distance_meters,
          durationSeconds: r.duration_seconds,
          avgHr: r.avg_hr,
        });
      }
      for (const ex of exerciseMap.values()) {
        for (const set of ex.sets) {
          set.splits = splitsBySet.get(set.id) ?? [];
        }
      }
    }

    // Enrich with last performance + PR data for each exercise
    const exerciseIds = [...new Set(Array.from(exerciseMap.values()).map((e: any) => e.exerciseId as number))];
    if (exerciseIds.length > 0) {
      // Last session's sets per exercise (excluding current workout).
      // Find the most recent workout_exercise entry per exercise, then grab its sets.
      const lastWeRows = db.all<{
        exercise_id: number; we_id: number; workout_date: string;
      }>(sql`
        SELECT we.exercise_id, we.id as we_id, w.date as workout_date
        FROM workout_exercises we
        JOIN workouts w ON we.workout_id = w.id
        WHERE we.exercise_id IN (${sql.join(exerciseIds.map(eid => sql`${eid}`), sql`, `)})
          AND w.id != ${id}
          AND EXISTS (
            SELECT 1 FROM sets s
            WHERE s.workout_exercise_id = we.id AND s.is_warmup = 0 AND s.reps > 0 AND ${PERFORMED_SET()}
          )
        ORDER BY w.date DESC, we.id DESC
      `);

      // Pick the most recent workout_exercise per exercise
      const latestWeIds = new Map<number, { weId: number; date: string }>();
      for (const r of lastWeRows) {
        if (!latestWeIds.has(r.exercise_id)) {
          latestWeIds.set(r.exercise_id, { weId: r.we_id, date: r.workout_date });
        }
      }

      const lastPerf = new Map<number, { date: string; sets: { reps: number; weightKg: number }[] }>();
      if (latestWeIds.size > 0) {
        const weIds = [...latestWeIds.values()].map(v => v.weId);
        const setRows = db.all<{
          we_id: number; reps: number; weight_kg: number;
        }>(sql`
          SELECT s.workout_exercise_id as we_id, s.reps, s.weight_kg
          FROM sets s
          WHERE s.workout_exercise_id IN (${sql.join(weIds.map(wid => sql`${wid}`), sql`, `)})
            AND s.is_warmup = 0
            AND s.reps > 0
            AND ${PERFORMED_SET()}
          ORDER BY s.id ASC
        `);

        // Build a we_id → exercise_id reverse map
        const weToExercise = new Map<number, number>();
        for (const [exId, v] of latestWeIds) weToExercise.set(v.weId, exId);

        for (const r of setRows) {
          const exId = weToExercise.get(r.we_id)!;
          if (!lastPerf.has(exId)) {
            lastPerf.set(exId, { date: latestWeIds.get(exId)!.date, sets: [] });
          }
          lastPerf.get(exId)!.sets.push({ reps: r.reps, weightKg: r.weight_kg });
        }
      }

      // PR weight per exercise (all-time max, excluding current workout)
      const prRows = db.all<{ exercise_id: number; max_weight: number }>(sql`
        SELECT we.exercise_id, MAX(s.weight_kg) as max_weight
        FROM sets s
        JOIN workout_exercises we ON s.workout_exercise_id = we.id
        JOIN workouts w ON we.workout_id = w.id
        WHERE we.exercise_id IN (${sql.join(exerciseIds.map(eid => sql`${eid}`), sql`, `)})
          AND w.id != ${id}
          AND s.is_warmup = 0
          AND s.weight_kg <> 0
          AND ${PERFORMED_SET()}
        GROUP BY we.exercise_id
      `);
      const prMap = new Map(prRows.map(r => [r.exercise_id, r.max_weight]));

      for (const ex of exerciseMap.values()) {
        ex.lastPerformance = lastPerf.get(ex.exerciseId) ?? null;
        ex.prWeightKg = prMap.get(ex.exerciseId) ?? null;
      }
    }

    return { ...workout, exercises: Array.from(exerciseMap.values()) };
  });

  // Create workout
  app.post<{ Body: { date: string; locationProfile?: string; notes?: string } }>('/workouts', { schema: { body: createWorkoutBody } }, async (req, reply) => {
    const { date, locationProfile, notes } = req.body;
    if (!isCalendarDate(date)) return reply.status(400).send(BAD_DATE);
    const result = db.insert(schema.workouts)
      .values({ date, locationProfile, notes, startedAt: startedAtForNewWorkout(date) })
      .returning().get();
    return reply.status(201).send(result);
  });

  // Batch start workout — create workout + exercises + sets in a single transaction
  app.post<{
    Body: {
      date: string;
      notes?: string;
      locationProfile?: string;
      exercises: Array<{
        exerciseId: number;
        displayOrder: number;
        supersetGroup?: number | null;
        sets: Array<{
          reps: number;
          weightKg: number;
          isWarmup?: boolean;
        }>;
      }>;
    };
  }>('/workouts/start', { schema: { body: startWorkoutBody } }, async (req, reply) => {
    const { date, notes, locationProfile, exercises } = req.body;
    if (!isCalendarDate(date)) return reply.status(400).send(BAD_DATE);

    const result = db.transaction((tx) => {
      const workout = tx.insert(schema.workouts)
        .values({ date, notes, locationProfile, startedAt: startedAtForNewWorkout(date) })
        .returning()
        .get();

      for (const ex of exercises) {
        const we = tx.insert(schema.workoutExercises)
          .values({
            workoutId: workout.id,
            exerciseId: ex.exerciseId,
            displayOrder: ex.displayOrder,
            supersetGroup: ex.supersetGroup ?? null,
          })
          .returning()
          .get();

        for (const set of ex.sets) {
          tx.insert(schema.sets)
            .values({
              workoutExerciseId: we.id,
              reps: set.reps,
              weightKg: set.weightKg,
              isWarmup: set.isWarmup ?? false,
            })
            .run();
        }
      }

      return workout;
    });

    return reply.status(201).send(result);
  });

  // Back-log a workout that already happened: one transaction, safe to retry
  // (clientKey), never live, sets saved as completed. See lib/backlog.ts.
  app.post<{ Body: BacklogBody }>('/workouts/backlog', { schema: { body: backlogWorkoutBody } }, async (req, reply) => {
    const result = saveBacklogWorkout(req.body);
    if (result.status === 'invalid') return reply.status(400).send({ error: result.error });
    if (result.status === 'conflict') {
      // The first save landed and the form was edited since. Say where it is.
      return reply.status(409).send({
        error: 'This workout was already saved. Open it to make changes.',
        workoutId: result.workoutId,
      });
    }
    return reply.status(result.status === 'created' ? 201 : 200).send({ ...result.workout, duplicate: result.status === 'duplicate' });
  });

  // Update workout (PUT)
  app.put<{ Params: { id: string }; Body: { date?: string; locationProfile?: string; notes?: string; effortRating?: number; startedAt?: string; endedAt?: string } }>(
    '/workouts/:id',
    { schema: { params: idParams, body: updateWorkoutBody } },
    async (req, reply) => {
      const id = parseInt(req.params.id);
      if (req.body.date !== undefined && !isCalendarDate(req.body.date)) return reply.status(400).send(BAD_DATE);
      // Unknown keys are stripped by the schema; nothing left is a bad request.
      if (Object.keys(req.body).length === 0) return reply.status(400).send({ error: 'Nothing to update' });
      // A stale endedAt stamp must not stretch an old workout's HR window.
      const body = dropStaleEndedAt(id, req.body);
      const result = Object.keys(body).length === 0
        ? db.select().from(schema.workouts).where(eq(schema.workouts.id, id)).get()
        : db.update(schema.workouts).set(body).where(eq(schema.workouts.id, id)).returning().get();
      if (!result) return reply.status(404).send({ error: 'Not found' });
      return result;
    }
  );

  // Update workout (PATCH)
  app.patch<{ Params: { id: string }; Body: { date?: string; locationProfile?: string; notes?: string; effortRating?: number; startedAt?: string; endedAt?: string } }>(
    '/workouts/:id',
    { schema: { params: idParams, body: updateWorkoutBody } },
    async (req, reply) => {
      const id = parseInt(req.params.id);
      if (req.body.date !== undefined && !isCalendarDate(req.body.date)) return reply.status(400).send(BAD_DATE);
      // Unknown keys are stripped by the schema; nothing left is a bad request.
      if (Object.keys(req.body).length === 0) return reply.status(400).send({ error: 'Nothing to update' });
      // A stale endedAt stamp must not stretch an old workout's HR window.
      const body = dropStaleEndedAt(id, req.body);
      const result = Object.keys(body).length === 0
        ? db.select().from(schema.workouts).where(eq(schema.workouts.id, id)).get()
        : db.update(schema.workouts).set(body).where(eq(schema.workouts.id, id)).returning().get();
      if (!result) return reply.status(404).send({ error: 'Not found' });
      return result;
    }
  );

  // Add exercise to existing workout. Optional `sets` creates the sets and
  // optional `replaceWorkoutExerciseId` deletes the exercise being swapped out,
  // all in ONE transaction so a dropped connection can't leave a half-swap.
  app.post<{
    Params: { id: string };
    Body: {
      exerciseId: number;
      displayOrder?: number;
      supersetGroup?: number | null;
      swapReason?: string;
      sets?: Array<{ reps?: number | null; weightKg?: number | null }>;
      replaceWorkoutExerciseId?: number;
    };
  }>(
    '/workouts/:id/exercises',
    { schema: { params: idParams, body: addWorkoutExerciseBody } },
    async (req, reply) => {
      const workoutId = parseInt(req.params.id);
      const { exerciseId, displayOrder = 0, supersetGroup, swapReason, sets, replaceWorkoutExerciseId } = req.body;

      const outcome = db.transaction((tx) => {
        // A swap replaces a slot: the new row takes the replaced row's position and
        // the body's displayOrder is ignored (the log page sends its on-screen
        // index, which sinks finished exercises and so differs from the server's).
        let slot = displayOrder;
        if (replaceWorkoutExerciseId !== undefined) {
          const old = tx
            .select({ workoutId: schema.workoutExercises.workoutId, displayOrder: schema.workoutExercises.displayOrder })
            .from(schema.workoutExercises)
            .where(eq(schema.workoutExercises.id, replaceWorkoutExerciseId))
            .get();
          if (!old || old.workoutId !== workoutId) return null;
          slot = old.displayOrder;
        }
        const we = tx
          .insert(schema.workoutExercises)
          .values({ workoutId, exerciseId, displayOrder: slot, supersetGroup: supersetGroup ?? null, swapReason: swapReason ?? null })
          .returning()
          .get();
        if (sets === undefined) {
          // Legacy shape: exactly the bare workout_exercise row.
          if (replaceWorkoutExerciseId !== undefined) {
            tx.delete(schema.workoutExercises).where(eq(schema.workoutExercises.id, replaceWorkoutExerciseId)).run();
          }
          return we;
        }
        const created = sets.map((s) =>
          tx
            .insert(schema.sets)
            .values({ workoutExerciseId: we.id, reps: s.reps ?? null, weightKg: s.weightKg ?? null })
            .returning()
            .get(),
        );
        if (replaceWorkoutExerciseId !== undefined) {
          // FK ON DELETE CASCADE removes the old exercise's sets.
          tx.delete(schema.workoutExercises).where(eq(schema.workoutExercises.id, replaceWorkoutExerciseId)).run();
        }
        return { ...we, sets: created };
      });

      if (outcome === null) {
        return reply.status(404).send({ error: 'replaceWorkoutExerciseId not found in this workout' });
      }
      // Heartbeat (#59), same as POST /sets: extend the live workout's HR window.
      if (sets !== undefined && sets.length > 0) touchWorkoutEnd(outcome.id);
      return reply.status(201).send(outcome);
    }
  );

  // Bulk delete workouts
  app.delete<{ Body: { ids: number[] } }>('/workouts/bulk', { schema: { body: bulkDeleteWorkoutsBody } }, async (req, reply) => {
    const { ids } = req.body;
    db.transaction((tx) => {
      for (const id of ids) {
        tx.delete(schema.workouts).where(eq(schema.workouts.id, id)).run();
      }
    });
    return reply.status(204).send();
  });

  // Delete workout
  app.delete<{ Params: { id: string } }>('/workouts/:id', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    db.delete(schema.workouts).where(eq(schema.workouts.id, id)).run();
    return reply.status(204).send();
  });

  // Create workout_exercise (link exercise to workout)
  app.post<{
    Body: { workoutId: number; exerciseId: number; displayOrder?: number; supersetGroup?: number | null };
  }>('/workout-exercises', { schema: { body: createWorkoutExerciseBody } }, async (req, reply) => {
    const { workoutId, exerciseId, displayOrder = 0, supersetGroup } = req.body;
    const result = db
      .insert(schema.workoutExercises)
      .values({ workoutId, exerciseId, displayOrder, supersetGroup: supersetGroup ?? null })
      .returning()
      .get();
    return reply.status(201).send(result);
  });

  // Export workouts for HealthKit writeback (used by iOS Shortcut)
  app.get<{ Querystring: { since?: string; date?: string } }>('/workouts/export', async (req) => {
    const dateFilter = req.query.date
      ? sql`w.date = ${req.query.date}`
      : sql`w.date >= ${req.query.since || '1970-01-01'}`;

    // Get latest body weight for MET-based calorie estimation
    const weightRow = db.get<{ body_weight_kg: number | null }>(sql`
      SELECT body_weight_kg FROM health_snapshots
      WHERE body_weight_kg IS NOT NULL ORDER BY date DESC LIMIT 1
    `);
    const bodyWeightKg = weightRow?.body_weight_kg || 80; // fallback 80kg

    // Pull one row per set (with its exercise name + Apple-source flag) rather
    // than pre-aggregating in SQL. Cardio-vs-strength is classified per set in JS
    // via the shared CARDIO_PATTERN (single source of truth — the old hardcoded
    // IN(...) lists omitted Hiking / Stair Stepper / Swimming, so manual cardio
    // for those was silently dropped). Apple-sourced sets (external_id IS NOT NULL,
    // i.e. source='apple_health') already live in Apple Health, so re-exporting
    // their energy would double-count — they contribute 0 min / 0 kcal.
    const setRows = db.all<{
      date: string;
      exercise_name: string;
      reps: number | null;
      is_apple: number;
    }>(sql`
      SELECT w.date,
        e.name as exercise_name,
        s.reps as reps,
        CASE WHEN s.external_id IS NOT NULL THEN 1 ELSE 0 END as is_apple
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN exercises e ON we.exercise_id = e.id
      LEFT JOIN sets s ON s.workout_exercise_id = we.id AND ${PERFORMED_SET()}
      WHERE ${dateFilter}
      ORDER BY w.date
    `);

    // Aggregate the exported (manual only) portion per date.
    const perDate = new Map<string, { strengthSets: number; cardioMinutes: number; hasCardio: boolean; hasStrength: boolean }>();
    for (const row of setRows) {
      let agg = perDate.get(row.date);
      if (!agg) {
        agg = { strengthSets: 0, cardioMinutes: 0, hasCardio: false, hasStrength: false };
        perDate.set(row.date, agg);
      }
      // Apple-sourced sets contribute nothing to the writeback (avoid double-count).
      if (row.is_apple) continue;
      // A workout_exercise with no performed sets yields a LEFT JOIN row with reps=null and
      // is_apple=0 — skip it (an empty exercise shouldn't register as strength).
      if (row.reps === null) continue;
      if (CARDIO_PATTERN.test(row.exercise_name)) {
        agg.cardioMinutes += row.reps; // reps = minutes for cardio exercises
        agg.hasCardio = true;
      } else {
        agg.strengthSets += 1;
        agg.hasStrength = true;
      }
    }

    const result: { date: string; durationMinutes: number; caloriesBurned: number; exerciseType: string }[] = [];
    for (const [date, agg] of perDate) {
      // MET-based estimation: strength ~4 METs, cardio ~5 METs (walking/cycling mix)
      // Formula: MET * bodyWeightKg * durationHours
      const strengthMinutes = agg.strengthSets * 2.5; // ~2.5 min per set including rest
      const cardioMinutes = agg.cardioMinutes;
      const strengthCals = 4 * bodyWeightKg * (strengthMinutes / 60);
      const cardioCals = 5 * bodyWeightKg * (cardioMinutes / 60);
      const totalMinutes = Math.round(strengthMinutes + cardioMinutes);

      // Drop rows that net to 0 exported minutes — e.g. a standalone Apple workout
      // whose sets are all Apple-sourced. Apple already has that session verbatim.
      if (totalMinutes === 0) continue;

      const exerciseType = agg.hasCardio && agg.hasStrength ? 'mixed' : agg.hasCardio ? 'cardio' : 'strength';

      result.push({
        date,
        durationMinutes: totalMinutes,
        caloriesBurned: Math.round(strengthCals + cardioCals),
        exerciseType,
      });
    }

    return result;
  });

  // Delete workout_exercise (cascades sets)
  app.delete<{ Params: { id: string } }>('/workout-exercises/:id', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    db.delete(schema.workoutExercises).where(eq(schema.workoutExercises.id, id)).run();
    return reply.status(204).send();
  });

  // Add set to workout exercise
  app.post<{
    Params: { id: string };
    Body: { reps?: number; weightKg?: number; isWarmup?: boolean; multiplier?: number; completed?: boolean };
  }>('/workout-exercises/:id/sets', { schema: { params: idParams, body: createSetForExerciseBody } }, async (req, reply) => {
    const workoutExerciseId = parseInt(req.params.id);
    const result = db
      .insert(schema.sets)
      .values({ workoutExerciseId, ...req.body })
      .returning()
      .get();
    return reply.status(201).send(result);
  });
}
