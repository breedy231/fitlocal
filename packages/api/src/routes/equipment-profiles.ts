import { FastifyInstance } from 'fastify';
import { and, eq, ne, sql } from 'drizzle-orm';
import { db, schema } from '../db.js';
import { idParams } from '../lib/http.js';

// Runtime validation (#82) — see routes/sets.ts for the conventions.
// name is non-nullable in updates: the column is NOT NULL.
const createProfileBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'availableEquipment'],
  properties: {
    name: { type: 'string', minLength: 1, pattern: '\\S' },
    availableEquipment: { type: 'array', items: { type: 'string' } },
  },
} as const;

const updateProfileBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: 'string', minLength: 1, pattern: '\\S' },
    availableEquipment: { type: 'array', items: { type: 'string' } },
  },
} as const;

const DUPLICATE_NAME = { error: 'A profile with that name already exists' };

// The UNIQUE index (idx_ep_name) is case-sensitive; the route also compares
// lower(name) so "travel" can't sit next to "Travel". excludeId lets a profile
// keep its own name on update.
function nameTaken(name: string, excludeId?: number): boolean {
  const sameName = sql`lower(${schema.equipmentProfiles.name}) = lower(${name})`;
  const where = excludeId === undefined ? sameName : and(sameName, ne(schema.equipmentProfiles.id, excludeId));
  return db.select({ id: schema.equipmentProfiles.id }).from(schema.equipmentProfiles).where(where).get() !== undefined;
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'SQLITE_CONSTRAINT_UNIQUE';
}

export async function equipmentProfileRoutes(app: FastifyInstance) {
  // List all profiles
  app.get('/equipment-profiles', async () => {
    return db.select().from(schema.equipmentProfiles).orderBy(schema.equipmentProfiles.id);
  });

  // Get single profile
  app.get<{ Params: { id: string } }>('/equipment-profiles/:id', async (req, reply) => {
    const id = parseInt(req.params.id);
    const result = db.select().from(schema.equipmentProfiles).where(eq(schema.equipmentProfiles.id, id)).get();
    if (!result) return reply.status(404).send({ error: 'Not found' });
    return result;
  });

  // Create profile
  app.post<{ Body: { name: string; availableEquipment: string[] } }>('/equipment-profiles', { schema: { body: createProfileBody } }, async (req, reply) => {
    const values = { ...req.body, name: req.body.name.trim() };
    if (nameTaken(values.name)) return reply.status(409).send(DUPLICATE_NAME);
    try {
      const result = db.insert(schema.equipmentProfiles).values(values).returning().get();
      return reply.status(201).send(result);
    } catch (err) {
      if (isUniqueViolation(err)) return reply.status(409).send(DUPLICATE_NAME);
      throw err;
    }
  });

  // Update profile
  app.put<{ Params: { id: string }; Body: { name?: string; availableEquipment?: string[] } }>('/equipment-profiles/:id', { schema: { params: idParams, body: updateProfileBody } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const existing = db.select({ id: schema.equipmentProfiles.id, name: schema.equipmentProfiles.name }).from(schema.equipmentProfiles).where(eq(schema.equipmentProfiles.id, id)).get();
    if (!existing) return reply.status(404).send({ error: 'Not found' });
    const values = req.body.name === undefined ? req.body : { ...req.body, name: req.body.name.trim() };
    // Re-saving the unchanged name must work even for legacy rows that differ only by case.
    if (values.name !== undefined && values.name !== existing.name && nameTaken(values.name, id)) return reply.status(409).send(DUPLICATE_NAME);
    try {
      return db.update(schema.equipmentProfiles).set(values).where(eq(schema.equipmentProfiles.id, id)).returning().get();
    } catch (err) {
      if (isUniqueViolation(err)) return reply.status(409).send(DUPLICATE_NAME);
      throw err;
    }
  });

  // Delete profile (block deleting the last one)
  app.delete<{ Params: { id: string } }>('/equipment-profiles/:id', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const existing = db.select({ id: schema.equipmentProfiles.id }).from(schema.equipmentProfiles).where(eq(schema.equipmentProfiles.id, id)).get();
    if (!existing) return reply.status(404).send({ error: 'Not found' });
    const count = db.select({ id: schema.equipmentProfiles.id }).from(schema.equipmentProfiles).all().length;
    if (count <= 1) return reply.status(400).send({ error: 'Cannot delete the last profile' });
    db.delete(schema.equipmentProfiles).where(eq(schema.equipmentProfiles.id, id)).run();
    return reply.status(204).send();
  });
}
