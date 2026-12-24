import { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { db, schema } from '../db.js';
import { computeProgression } from '../lib/progression.js';
import { idParams } from '../lib/http.js';
import { likeContains } from '../lib/sql-like.js';
import { PERFORMED_SET } from '../lib/performed-sets.js';
import { MOBILITY_PATTERN } from 'fitlocal-shared';

// Runtime validation (#82) — see routes/sets.ts for the conventions.
const createExerciseBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: {
    name: { type: 'string', minLength: 1 },
    primaryMuscles: { type: ['array', 'null'], items: { type: 'string' } },
    secondaryMuscles: { type: ['array', 'null'], items: { type: 'string' } },
    equipment: { type: ['array', 'null'], items: { type: 'string' } },
    movementType: { type: ['string', 'null'] },
  },
} as const;

// name stays non-null: the column is NOT NULL.
const updateExerciseBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: 'string', minLength: 1 },
    primaryMuscles: { type: ['array', 'null'], items: { type: 'string' } },
    secondaryMuscles: { type: ['array', 'null'], items: { type: 'string' } },
    equipment: { type: ['array', 'null'], items: { type: 'string' } },
    movementType: { type: ['string', 'null'] },
    description: { type: ['string', 'null'] },
    imageUrl: { type: ['string', 'null'] },
    restSeconds: { type: ['integer', 'null'] },
  },
} as const;

// GET /exercises/search. mobility=exclude (Add Exercise sheet) drops stretch and
// foam-roll rows before the 20-row cap, so a broad query can't fill the page with them.
const searchQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    q: { type: 'string' },
    mobility: { type: 'string', enum: ['exclude'] },
  },
} as const;

const SEARCH_LIMIT = 20;

export async function exerciseRoutes(app: FastifyInstance) {
  // Last performance for a single exercise (used when swapping exercises mid-workout)
  app.get<{ Params: { id: string }; Querystring: { excludeWorkoutId?: string } }>(
    '/exercises/:id/last-performance',
    { schema: { params: idParams } },
    async (req) => {
      const exerciseId = parseInt(req.params.id);
      const excludeId = req.query.excludeWorkoutId ? parseInt(req.query.excludeWorkoutId) : 0;
      const rows = db.all<{ reps: number; weight_kg: number; workout_date: string }>(sql`
        SELECT s.reps, s.weight_kg, w.date as workout_date
        FROM sets s
        JOIN workout_exercises we ON s.workout_exercise_id = we.id
        JOIN workouts w ON we.workout_id = w.id
        WHERE we.exercise_id = ${exerciseId}
          AND w.id != ${excludeId}
          AND s.is_warmup = 0
          AND s.reps > 0
          AND ${PERFORMED_SET()}
        ORDER BY w.date DESC, s.id ASC
      `);
      if (rows.length === 0) return { sets: [] };
      const date = rows[0].workout_date;
      return {
        date,
        sets: rows.filter(r => r.workout_date === date).map(r => ({ reps: r.reps, weightKg: r.weight_kg })),
      };
    }
  );
  app.get('/exercises', async () => {
    return db.select().from(schema.exercises).orderBy(schema.exercises.name);
  });

  // Search exercises by name
  app.get<{ Querystring: { q?: string; mobility?: 'exclude' } }>(
    '/exercises/search',
    { schema: { querystring: searchQuery } },
    async (req) => {
      const q = req.query.q?.trim();
      if (!q) return [];
      const base = db
        .select()
        .from(schema.exercises)
        .where(sql`${schema.exercises.name} LIKE ${likeContains(q)} ESCAPE '\\'`)
        .orderBy(schema.exercises.name);
      // A query that is itself a stretch ("foam roll") means the lifter wants them.
      if (req.query.mobility === 'exclude' && !MOBILITY_PATTERN.test(q)) {
        return base.all().filter(e => !MOBILITY_PATTERN.test(e.name)).slice(0, SEARCH_LIMIT);
      }
      return base.limit(SEARCH_LIMIT);
    }
  );

  app.get<{ Params: { id: string } }>('/exercises/:id', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const exercise = await db.select().from(schema.exercises).where(eq(schema.exercises.id, id)).get();
    if (!exercise) return reply.status(404).send({ error: 'Not found' });
    return exercise;
  });

  app.post<{
    Body: {
      name: string;
      primaryMuscles?: string[];
      secondaryMuscles?: string[];
      equipment?: string[];
      movementType?: string;
    };
  }>('/exercises', { schema: { body: createExerciseBody } }, async (req, reply) => {
    // A name that already exists returns the stored row, unchanged, with 200 (spec 88),
    // so a retry or a repeated unknown name can still start a workout. The match is
    // exact and case-sensitive, like the UNIQUE index. No await between the lookup and
    // the insert: better-sqlite3 is synchronous, which is what keeps this race-free.
    const existing = db.select().from(schema.exercises).where(eq(schema.exercises.name, req.body.name)).get();
    if (existing) return reply.status(200).send(existing);
    const result = db.insert(schema.exercises).values(req.body).returning().get();
    return reply.status(201).send(result);
  });

  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/exercises/:id', { schema: { params: idParams, body: updateExerciseBody } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const result = db.update(schema.exercises).set(req.body).where(eq(schema.exercises.id, id)).returning().get();
    if (!result) return reply.status(404).send({ error: 'Not found' });
    return result;
  });

  // Get progression/estimation for an exercise
  app.get<{ Params: { id: string } }>('/exercises/:id/progression', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const exercise = db.select().from(schema.exercises).where(eq(schema.exercises.id, id)).get();
    if (!exercise) return reply.status(404).send({ error: 'Not found' });
    return computeProgression(id, exercise.name, db);
  });

  app.delete<{ Params: { id: string } }>('/exercises/:id', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    db.delete(schema.exercises).where(eq(schema.exercises.id, id)).run();
    return reply.status(204).send();
  });
}
