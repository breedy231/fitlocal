import { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db, schema } from '../db.js';
import { isLiveForHeartbeat, touchWorkoutEnd } from '../lib/session-window.js';
import { idParams } from '../lib/http.js';

// Runtime validation (#82). additionalProperties: false + Fastify's default
// AJV removeAdditional strips unknown keys before they reach Drizzle — so a
// body can't overwrite `id` or re-parent a set via `workoutExerciseId` (the
// UI never moves sets between exercises). Fields are nullable because the
// client sends null to clear a value.
const setFields = {
  reps: { type: ['integer', 'null'], minimum: 0 },
  weightKg: { type: ['number', 'null'] },
  isWarmup: { type: ['boolean', 'null'] },
  rpe: { type: ['number', 'null'] },
  multiplier: { type: ['number', 'null'] },
  durationSeconds: { type: ['number', 'null'], minimum: 0 },
  distanceMeters: { type: ['number', 'null'], minimum: 0 },
  resistance: { type: ['number', 'null'], minimum: 0 },
  completed: { type: ['boolean', 'null'] },
} as const;

const createSetBody = {
  type: 'object',
  additionalProperties: false,
  required: ['workoutExerciseId'],
  properties: { workoutExerciseId: { type: 'integer' }, ...setFields },
} as const;

// minProperties: a body that strips down to {} would make Drizzle's .set({})
// throw — reject it as a 400 instead.
// clearDistance is not a column: it is the history edit page saying the user
// emptied the distance box on purpose (see updateSet).
const updateSetBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: { ...setFields, clearDistance: { type: 'boolean' } },
} as const;

// Apply a PUT/PATCH body to a set. One guard: a set measured by the Apple Watch
// (source = 'apple_health') keeps its distance when the body says
// `distanceMeters: null`. A log page with an old cached copy of the set can
// still send that null as a stale blank, not as a request to clear. A real
// number still overwrites, and `clearDistance: true` (the history edit page,
// when the user empties the box) clears it.
function updateSet(id: number, body: Record<string, unknown>) {
  const existing = db.select().from(schema.sets).where(eq(schema.sets.id, id)).get();
  if (!existing) return undefined;
  const { clearDistance, ...changes } = body;
  if (clearDistance === true) {
    changes.distanceMeters = null;
  } else if (existing.source === 'apple_health' && changes.distanceMeters === null) {
    delete changes.distanceMeters;
  }
  // Only a dropped key can empty the body here (the schema rejects {}): the
  // set is already what the caller should see.
  if (Object.keys(changes).length === 0 && Object.keys(body).length > 0) return existing;
  return db.update(schema.sets).set(changes).where(eq(schema.sets.id, id)).returning().get();
}

// The history edit page sends `?heartbeat=0`: correcting a logged set there
// must never move the workout's HR window.
const wantsHeartbeat = (query: unknown) => (query as { heartbeat?: string } | undefined)?.heartbeat !== '0';

function wasLiveBefore(setId: number): boolean {
  const row = db.select({ weId: schema.sets.workoutExerciseId }).from(schema.sets).where(eq(schema.sets.id, setId)).get();
  return !!row && isLiveForHeartbeat(row.weId);
}

export async function setRoutes(app: FastifyInstance) {
  // Add set to a workout exercise
  app.post<{
    Body: { workoutExerciseId: number; reps?: number; weightKg?: number; isWarmup?: boolean; rpe?: number };
  }>('/sets', { schema: { body: createSetBody } }, async (req, reply) => {
    const result = db.insert(schema.sets).values(req.body).returning().get();
    // Heartbeat: extend the workout's HR window to this activity (#59).
    touchWorkoutEnd(result.workoutExerciseId);
    return reply.status(201).send(result);
  });

  // Update set (PUT)
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/sets/:id', { schema: { params: idParams, body: updateSetBody } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const heartbeat = wantsHeartbeat(req.query);
    // Asked before the write: ticking the last open set must still count as live.
    const wasLive = heartbeat && wasLiveBefore(id);
    const result = updateSet(id, req.body);
    if (!result) return reply.status(404).send({ error: 'Not found' });
    if (heartbeat) touchWorkoutEnd(result.workoutExerciseId, new Date(), wasLive);
    return result;
  });

  // Update set (PATCH)
  app.patch<{ Params: { id: string }; Body: { reps?: number; weightKg?: number; rpe?: number; durationSeconds?: number; distanceMeters?: number; resistance?: number } }>('/sets/:id', { schema: { params: idParams, body: updateSetBody } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const heartbeat = wantsHeartbeat(req.query);
    // Asked before the write: ticking the last open set must still count as live.
    const wasLive = heartbeat && wasLiveBefore(id);
    const result = updateSet(id, req.body);
    if (!result) return reply.status(404).send({ error: 'Not found' });
    if (heartbeat) touchWorkoutEnd(result.workoutExerciseId, new Date(), wasLive);
    return result;
  });

  // Delete set
  app.delete<{ Params: { id: string } }>('/sets/:id', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    db.delete(schema.sets).where(eq(schema.sets.id, id)).run();
    return reply.status(204).send();
  });
}
