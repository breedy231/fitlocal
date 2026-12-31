import { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db, schema } from '../db.js';
import { computeProgressionBatch } from '../lib/progression.js';
import { idParams } from '../lib/http.js';
import { fuzzyMatchExercise, loadMatchCandidates } from '../lib/exercise-name-match.js';

// Runtime validation (#82) — see routes/sets.ts for the conventions.
const createRoutineBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'text'],
  properties: {
    name: { type: 'string', minLength: 1, pattern: '\\S' },
    text: { type: 'string', minLength: 1 },
  },
} as const;

// Routine JSON export/import (spec 02). Permissive (additionalProperties:
// true) like programs' import-json: a file may carry fields from a newer
// export, and rejecting them would make old installs unable to restore it.
// `version` and `kind` are optional so a hand-written file works, but if
// present they must say "routine v1".
const importRoutineJsonBody = {
  type: 'object',
  additionalProperties: true,
  required: ['name', 'exercises'],
  properties: {
    version: { const: 1 },
    kind: { const: 'routine' },
    name: { type: 'string', minLength: 1, pattern: '\\S' },
    exercises: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: true,
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, pattern: '\\S' },
          sets: { type: 'integer', minimum: 1 },
          reps: { type: 'string', pattern: '\\S' },
        },
      },
    },
  },
} as const;

// Defaults for an exercise given as a bare name; shared by POST /routines and
// the JSON import so the two can't drift.
const DEFAULT_TARGET_SETS = 3;
const DEFAULT_TARGET_REPS = '10';

// POST /routines accepts 1 to 20 sets on a typed line (the JSON import only
// requires >= 1).
const MIN_LINE_SETS = 1;
const MAX_LINE_SETS = 20;

interface RoutineExercise {
  exerciseName: string;
  exerciseId: number | null;
  targetSets: number;
  targetReps: string;
}

interface ParsedLine {
  exerciseName: string;
  targetSets: number;
  targetReps: string;
}

// One leading list marker: "-", "*", "•", or 1-2 digits then "." or ")", then
// a space (or the end of the line, so a lone marker is skipped). "1.5 Rep
// Squat", "90/90 Stretch" and "-5 Squat" have no marker.
const LIST_MARKER = /^(?:[-*•]|\d{1,2}[.)])(?:\s+|$)/;

// Reps: "10" or a range "8-12" (hyphen or en dash, spaces allowed), then an
// optional "reps" (dropped) and optional "each" / "each side" (kept, group 1
// of the tail). A reversed range such as "12-8" is kept as typed.
const REPS = '(\\d+(?:\\s*[-–]\\s*\\d+)?)(?:\\s*reps?\\b)?(?:\\s+(each(?:\\s+side)?)\\b)?';
// "3x8-12 exercise name" and "exercise name 3x8-12".
const PREFIX_LINE = new RegExp(`^(\\d+)\\s*[x×]\\s*${REPS}\\s+(.+)$`, 'i');
const SUFFIX_LINE = new RegExp(`^(.+?)\\s+(\\d+)\\s*[x×]\\s*${REPS}$`, 'i');
// Backtracking can hand a keyword to the name ("3x10 each side" -> "side");
// such a match is rejected and the line is left as a bare name.
const KEYWORD_ONLY_NAME = /^(?:reps?|each|side|each\s+side)$/i;

// The stored reps string: range as "8-12", keyword lowercased ("10 each").
function formatReps(reps: string, each: string | undefined): string {
  const range = reps.replace(/\s*[-–]\s*/, '-');
  return each ? `${range} ${each.toLowerCase().replace(/\s+/g, ' ')}` : range;
}

// A separator between the name and the sets x reps ("Squat - 3x10",
// "3x10: Squat"). Only dropped on a line that has sets x reps. Inside a name
// ("T-Bar Row", "Pull-Up") a hyphen has no space around it, so it stays.
const TRAILING_SEPARATOR = /(?:\s+[-–—]|:)$/;
const LEADING_SEPARATOR = /^[-–—:]\s+/;
const SEPARATOR_ONLY = /^[-–—:]$/;

// The name with its stray separator removed; '' when nothing else is left.
function stripSeparator(name: string, separator: RegExp): string {
  const trimmed = name.trim();
  return SEPARATOR_ONLY.test(trimmed) ? '' : trimmed.replace(separator, '').trim();
}

// A usable name, or null so the caller treats the line as not matched.
function usableName(name: string): string | null {
  return name.length > 0 && !KEYWORD_ONLY_NAME.test(name) ? name : null;
}

// Returns null for a line that is only a list marker.
function parseRoutineLine(rawLine: string): ParsedLine | null {
  const line = rawLine.replace(LIST_MARKER, '').trim();
  if (line.length === 0) return null;

  const prefix = PREFIX_LINE.exec(line);
  const prefixName = prefix && usableName(stripSeparator(prefix[4], LEADING_SEPARATOR));
  if (prefix && prefixName) {
    return { exerciseName: prefixName, targetSets: parseInt(prefix[1]), targetReps: formatReps(prefix[2], prefix[3]) };
  }
  const suffix = SUFFIX_LINE.exec(line);
  const suffixName = suffix && usableName(stripSeparator(suffix[1], TRAILING_SEPARATOR));
  if (suffix && suffixName) {
    return { exerciseName: suffixName, targetSets: parseInt(suffix[2]), targetReps: formatReps(suffix[3], suffix[4]) };
  }
  return { exerciseName: line, targetSets: DEFAULT_TARGET_SETS, targetReps: DEFAULT_TARGET_REPS };
}

export async function routineRoutes(app: FastifyInstance) {

  // List all routines
  app.get('/routines', async () => {
    return db.select().from(schema.routines).all();
  });

  // Get routine with progression data
  app.get<{ Params: { id: string } }>('/routines/:id', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const routine = db.select().from(schema.routines).where(eq(schema.routines.id, id)).get();
    if (!routine) return reply.status(404).send({ error: 'Routine not found' });

    // Fetch all exercises with workout counts for fuzzy matching
    const allExercises = loadMatchCandidates(db);

    const exercises = routine.exercises as RoutineExercise[];

    // Resolve exercise IDs via fuzzy match where needed
    for (const ex of exercises) {
      if (!ex.exerciseId) {
        const match = fuzzyMatchExercise(ex.exerciseName, allExercises);
        if (match) ex.exerciseId = match.id;
      }
    }

    // Compute progression for matched exercises
    const matched = exercises.filter(ex => ex.exerciseId != null);
    const progressionMap = matched.length > 0
      ? computeProgressionBatch(
          matched.map(ex => ({ id: ex.exerciseId!, name: ex.exerciseName })),
          db
        )
      : new Map();

    const enriched = exercises.map(ex => {
      const prog = ex.exerciseId ? progressionMap.get(ex.exerciseId) : null;
      // A matched exercise with no history still gets a result, flagged
      // isEstimate by computeProgressionBatch. Unmatched has no result at all.
      const isEstimate = prog ? (prog.isEstimate ?? false) : true;
      let suggestedWeightKg: number | null = null;
      let suggestedReps: number | null = null;
      let repRange: { min: number; max: number } | null = null;
      let directive: string | null = null;
      let layoffDays: number | null = null;

      if (prog) {
        suggestedWeightKg = prog.weightKg;
        suggestedReps = prog.reps;
        repRange = { min: prog.repRange.min, max: prog.repRange.max };
        directive = prog.directive;
        layoffDays = prog.layoffDays ?? null;
      }

      return {
        exerciseName: ex.exerciseName,
        exerciseId: ex.exerciseId,
        targetSets: ex.targetSets,
        targetReps: ex.targetReps,
        suggestedWeightKg,
        suggestedReps,
        repRange,
        progression: directive,
        layoffDays,
        isEstimate,
      };
    });

    return { ...routine, exercises: enriched };
  });

  // Create routine from text (exercise names, one per line)
  app.post<{ Body: { name: string; text: string } }>('/routines', { schema: { body: createRoutineBody } }, async (req, reply) => {
    const name = req.body.name.trim();
    const text = req.body.text;

    // Parse lines (see parseRoutineLine for the accepted shapes).
    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    const parsedLines = lines
      .map(line => ({ line, parsed: parseRoutineLine(line) }))
      .filter((p): p is { line: string; parsed: ParsedLine } => p.parsed !== null);
    if (parsedLines.length === 0) {
      return reply.status(400).send({ error: 'A routine needs at least one exercise. Put one exercise name per line.' });
    }

    // Fetch all exercises with workout counts
    const allExercises = loadMatchCandidates(db);

    let badLine: string | null = null;
    const exercises: RoutineExercise[] = parsedLines.map(({ line, parsed }) => {
      const { exerciseName, targetSets, targetReps } = parsed;
      // Quote the line as typed (marker and all) in the error.
      if ((targetSets < MIN_LINE_SETS || targetSets > MAX_LINE_SETS) && badLine === null) badLine = line;

      const fuzzy = fuzzyMatchExercise(exerciseName, allExercises);
      return {
        exerciseName: fuzzy ? fuzzy.name : exerciseName,
        exerciseId: fuzzy ? fuzzy.id : null,
        targetSets,
        targetReps,
      };
    });

    if (badLine !== null) {
      return reply.status(400).send({ error: `Sets must be between ${MIN_LINE_SETS} and ${MAX_LINE_SETS}: "${badLine}"` });
    }

    const result = db.insert(schema.routines).values({
      name,
      exercises: exercises as any,
    }).returning().get();

    return reply.status(201).send({
      id: result.id,
      name: result.name,
      exercises,
      matched: exercises.filter(e => e.exerciseId != null).length,
      unmatched: exercises.filter(e => e.exerciseId == null).length,
    });
  });

  // Export routine as portable JSON. exerciseId is deliberately omitted: ids
  // differ between installs, so the importer re-matches by name.
  app.get<{ Params: { id: string } }>('/routines/:id/export', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const routine = db.select().from(schema.routines).where(eq(schema.routines.id, id)).get();
    if (!routine) return reply.status(404).send({ error: 'Routine not found' });

    reply.header('Content-Disposition', `attachment; filename="${routine.name.replace(/[^a-zA-Z0-9]/g, '_')}.json"`);
    return {
      version: 1,
      kind: 'routine',
      name: routine.name,
      exercises: (routine.exercises as RoutineExercise[]).map(ex => ({
        name: ex.exerciseName,
        sets: ex.targetSets,
        reps: ex.targetReps,
      })),
    };
  });

  // Import a routine from the JSON that /routines/:id/export produces.
  app.post<{ Body: { name: string; exercises: { name: string; sets?: number; reps?: string }[] } }>(
    '/routines/import-json',
    {
      schema: { body: importRoutineJsonBody },
      // Runs before validation so a program file (it has `days`, no
      // `exercises`) gets an explanation instead of "required property".
      preValidation: async (req, reply) => {
        const b = req.body as { days?: unknown; exercises?: unknown } | null;
        if (b && typeof b === 'object' && Array.isArray(b.days) && b.exercises === undefined) {
          return reply.status(400).send({
            error: 'This looks like a program file, not a routine. Import it from the Programs page.',
          });
        }
      },
    },
    async (req, reply) => {
      const name = req.body.name.trim();
      const items = req.body.exercises.map(i => ({ ...i, name: i.name.trim() }));
      const candidates = loadMatchCandidates(db);

      // Same as POST /routines: a matched exercise takes the local exercise's
      // name, so the name on screen is the exercise whose history drives the
      // suggested weights. Unmatched names are kept as written, id null.
      const exercises: RoutineExercise[] = items.map(item => {
        const match = fuzzyMatchExercise(item.name, candidates);
        return {
          exerciseName: match ? match.name : item.name,
          exerciseId: match ? match.id : null,
          targetSets: item.sets ?? DEFAULT_TARGET_SETS,
          targetReps: item.reps ?? DEFAULT_TARGET_REPS,
        };
      });

      const result = db.insert(schema.routines).values({ name, exercises }).returning().get();
      return reply.status(201).send({ id: result.id, name: result.name, exercisesImported: exercises.length });
    },
  );

  // Delete routine
  app.delete<{ Params: { id: string } }>('/routines/:id', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    db.delete(schema.routines).where(eq(schema.routines.id, id)).run();
    return reply.status(204).send();
  });
}
