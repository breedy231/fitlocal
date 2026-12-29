import { FastifyInstance } from 'fastify';
import { sql, eq, asc } from 'drizzle-orm';
import { db, schema } from '../db.js';
import { parseMASPdf } from '../lib/pdf-parser.js';
import { computeProgression, estimateWeightForNewExercise, classifyExercise, getRepRange } from '../lib/progression.js';
import { idParams } from '../lib/http.js';
import { localDate, mondayOf, daysBetween } from '../lib/session-window.js';
import { fuzzyMatchExercise, loadMatchCandidates, matchForPdfImport } from '../lib/exercise-name-match.js';
import { PERFORMED_EXERCISE } from '../lib/performed-sets.js';
import { CARDIO_PATTERN } from 'fitlocal-shared';

// Runtime validation (#82). Deliberately permissive (additionalProperties:
// true at every level): this validates external user JSON whose optional
// fields the handler reads directly — stripping unknown keys would eat data.
// sets/reps/restSeconds also allow null: GET /programs/:id/export writes null
// for an unset target, and the file must import back.
const importProgramJsonBody = {
  type: 'object',
  additionalProperties: true,
  required: ['name', 'days'],
  properties: {
    name: { type: 'string', minLength: 1, pattern: '\\S' },
    days: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: true,
        properties: {
          exercises: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: true,
              required: ['name'],
              properties: {
                name: { type: 'string', minLength: 1, pattern: '\\S' },
                sets: { type: ['integer', 'null'], minimum: 1 },
                reps: { type: ['string', 'null'] },
                restSeconds: { type: ['integer', 'null'], minimum: 0 },
              },
            },
          },
        },
      },
    },
  },
} as const;

export async function programRoutes(app: FastifyInstance) {

  // List all programs
  app.get('/programs', async () => {
    const programs = db.select().from(schema.programs).all();
    return programs.map(p => {
      const days = db.select().from(schema.programDays)
        .where(eq(schema.programDays.programId, p.id))
        .orderBy(asc(schema.programDays.dayOrder))
        .all();
      return { ...p, dayCount: days.length };
    });
  });

  // Get a single program with full structure
  app.get<{ Params: { id: string } }>('/programs/:id', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const program = db.select().from(schema.programs).where(eq(schema.programs.id, id)).get();
    if (!program) return reply.status(404).send({ error: 'Program not found' });

    const days = db.select().from(schema.programDays)
      .where(eq(schema.programDays.programId, id))
      .orderBy(asc(schema.programDays.dayOrder))
      .all();

    const daysWithExercises = days.map(day => {
      const exercises = db.select().from(schema.programExercises)
        .where(eq(schema.programExercises.programDayId, day.id))
        .orderBy(asc(schema.programExercises.displayOrder))
        .all();
      return { ...day, exercises };
    });

    return { ...program, days: daysWithExercises };
  });

  // Import program from M&S PDF
  app.post('/programs/import-pdf', async (req, reply) => {
    const pdfBuffer = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(req.body as string, 'binary');

    if (pdfBuffer.length < 100) {
      return reply.status(400).send({ error: 'Invalid PDF data' });
    }

    let parsed: ReturnType<typeof parseMASPdf>;
    try {
      parsed = parseMASPdf(pdfBuffer);
    } catch (err) {
      req.log.error({ err }, 'PDF import: could not parse the PDF');
      // The shell answers 127 when the pdftotext command is not installed.
      if ((err as { status?: number })?.status === 127) {
        return reply.status(503).send({ error: "PDF import isn't available on this server. Use Import JSON." });
      }
      return reply.status(400).send({ error: "Couldn't read that PDF" });
    }

    if (parsed.days.length === 0) {
      return reply.status(400).send({ error: 'No workout days found in PDF' });
    }

    // The inserts below only add program rows, so the candidates never change.
    const allExercises = loadMatchCandidates(db);

    // One transaction: if anything throws, no program, day or exercise row stays.
    const result = db.transaction((tx) => {
      const program = tx.insert(schema.programs).values({
        name: parsed.name || 'Imported Program',
        description: parsed.description,
        daysPerWeek: parsed.daysPerWeek ?? parsed.days.length,
        durationWeeks: parsed.durationWeeks,
        source: parsed.source || 'muscleandstrength.com',
      }).returning().get();

      let totalExercises = 0;

      for (let dayIdx = 0; dayIdx < parsed.days.length; dayIdx++) {
        const pDay = parsed.days[dayIdx];

        const day = tx.insert(schema.programDays).values({
          programId: program.id,
          name: pDay.name,
          dayOrder: dayIdx,
          musclesFocus: pDay.musclesFocus,
        }).returning().get();

        for (let exIdx = 0; exIdx < pDay.exercises.length; exIdx++) {
          const pEx = pDay.exercises[exIdx];

          // Link to an existing exercise (exact name with history, then fuzzy with history)
          const match = matchForPdfImport(pEx.name, allExercises);

          tx.insert(schema.programExercises).values({
            programDayId: day.id,
            exerciseName: pEx.name,
            exerciseId: match ? match.id : null,
            displayOrder: exIdx,
            targetSets: pEx.sets,
            targetReps: pEx.reps,
            restSeconds: pEx.restSeconds,
            notes: pEx.notes,
          }).run();

          totalExercises++;
        }
      }

      return { id: program.id, name: program.name, exercisesImported: totalExercises };
    });

    return reply.status(201).send({
      id: result.id,
      name: result.name,
      daysImported: parsed.days.length,
      exercisesImported: result.exercisesImported,
      days: parsed.days.map(d => ({ name: d.name, musclesFocus: d.musclesFocus, exerciseCount: d.exercises.length })),
    });
  });

  // Export program as JSON
  app.get<{ Params: { id: string } }>('/programs/:id/export', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const program = db.select().from(schema.programs).where(eq(schema.programs.id, id)).get();
    if (!program) return reply.status(404).send({ error: 'Program not found' });

    const days = db.select().from(schema.programDays)
      .where(eq(schema.programDays.programId, id))
      .orderBy(asc(schema.programDays.dayOrder))
      .all();

    const exported = {
      version: 1,
      name: program.name,
      description: program.description,
      daysPerWeek: program.daysPerWeek,
      durationWeeks: program.durationWeeks,
      source: program.source,
      cardioPlan: program.cardioPlan,
      days: days.map(day => {
        const exercises = db.select().from(schema.programExercises)
          .where(eq(schema.programExercises.programDayId, day.id))
          .orderBy(asc(schema.programExercises.displayOrder))
          .all();
        return {
          name: day.name,
          musclesFocus: day.musclesFocus,
          exercises: exercises.map(ex => ({
            name: ex.exerciseName,
            sets: ex.targetSets,
            reps: ex.targetReps,
            restSeconds: ex.restSeconds,
            notes: ex.notes,
          })),
        };
      }),
    };

    reply.header('Content-Disposition', `attachment; filename="${program.name.replace(/[^a-zA-Z0-9]/g, '_')}.json"`);
    return exported;
  });

  // Import program from JSON
  app.post('/programs/import-json', { schema: { body: importProgramJsonBody } }, async (req, reply) => {
    const data = req.body as any;

    // Fetch all exercises for matching
    const allExercises = loadMatchCandidates(db);

    // One transaction: if anything throws, no program, day or exercise row stays.
    const result = db.transaction((tx) => {
      const program = tx.insert(schema.programs).values({
        name: data.name.trim(),
        description: data.description || null,
        daysPerWeek: data.daysPerWeek || data.days.length,
        durationWeeks: data.durationWeeks || null,
        source: data.source || 'json-import',
        cardioPlan: data.cardioPlan || null,
      }).returning().get();

      let totalExercises = 0;

      for (let dayIdx = 0; dayIdx < data.days.length; dayIdx++) {
        const pDay = data.days[dayIdx];
        const day = tx.insert(schema.programDays).values({
          programId: program.id,
          name: pDay.name || `Day ${dayIdx + 1}`,
          dayOrder: dayIdx,
          musclesFocus: pDay.musclesFocus || null,
        }).returning().get();

        for (let exIdx = 0; exIdx < (pDay.exercises?.length || 0); exIdx++) {
          const pEx = pDay.exercises[exIdx];
          const match = fuzzyMatchExercise(pEx.name, allExercises);

          tx.insert(schema.programExercises).values({
            programDayId: day.id,
            exerciseName: pEx.name,
            exerciseId: match?.id || null,
            displayOrder: exIdx,
            targetSets: pEx.sets || null,
            targetReps: pEx.reps || null,
            restSeconds: pEx.restSeconds ?? null,
            notes: pEx.notes || null,
          }).run();

          totalExercises++;
        }
      }

      return { id: program.id, name: program.name, exercisesImported: totalExercises };
    });

    return reply.status(201).send({
      id: result.id,
      name: result.name,
      daysImported: data.days.length,
      exercisesImported: result.exercisesImported,
    });
  });

  // Delete a program
  app.delete<{ Params: { id: string } }>('/programs/:id', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    db.delete(schema.programs).where(eq(schema.programs.id, id)).run();
    return reply.status(204).send();
  });

  // Activate a program (set it as the current program to follow)
  app.post<{ Params: { id: string } }>('/programs/:id/activate', { schema: { params: idParams } }, async (req, reply) => {
    const id = parseInt(req.params.id);
    const program = db.select().from(schema.programs).where(eq(schema.programs.id, id)).get();
    if (!program) return reply.status(404).send({ error: 'Program not found' });

    // Clear any existing active program
    db.delete(schema.activeProgram).run();

    const today = localDate();
    const active = db.insert(schema.activeProgram).values({
      programId: id,
      startDate: today,
      currentDayIndex: 0,
    }).returning().get();

    return { active, program };
  });

  // Deactivate the current program
  app.delete('/programs/active', async (_req, reply) => {
    db.delete(schema.activeProgram).run();
    return reply.status(204).send();
  });

  // Get the current active program and next workout day
  app.get('/programs/active', async (_req, reply) => {
    const active = db.select().from(schema.activeProgram).get();
    if (!active) return reply.status(404).send({ error: 'No active program' });

    const program = db.select().from(schema.programs).where(eq(schema.programs.id, active.programId)).get();
    if (!program) return reply.status(404).send({ error: 'Program not found' });

    const days = db.select().from(schema.programDays)
      .where(eq(schema.programDays.programId, program.id))
      .orderBy(asc(schema.programDays.dayOrder))
      .all();

    // A program whose days were all deleted has no next day; that is not an error.
    if (days.length === 0) {
      return { program: { id: program.id, name: program.name }, dayIndex: 0, totalDays: 0, day: null, cardio: null };
    }

    const currentDay = days[active.currentDayIndex % days.length];
    if (!currentDay) return reply.status(500).send({ error: 'Invalid day index' });

    const exercises = db.select().from(schema.programExercises)
      .where(eq(schema.programExercises.programDayId, currentDay.id))
      .orderBy(asc(schema.programExercises.displayOrder))
      .all();

    // Enrich with progression data — fuzzy match unlinked exercises on the fly
    const allExercises = loadMatchCandidates(db);
    const enriched = exercises.map(ex => {
      let exerciseId = ex.exerciseId;

      // If no linked exercise, try fuzzy match
      if (!exerciseId) {
        const fuzzy = fuzzyMatchExercise(ex.exerciseName, allExercises);
        if (fuzzy) {
          exerciseId = fuzzy.id;
          // Persist the link for future lookups
          db.run(sql`UPDATE program_exercises SET exercise_id = ${fuzzy.id} WHERE id = ${ex.id}`);
        }
      }

      if (exerciseId) {
        const prog = computeProgression(exerciseId, ex.exerciseName, db);
        return {
          ...ex,
          exerciseId,
          progression: prog.directive,
          layoffDays: prog.layoffDays ?? null,
          suggestedWeightKg: prog.weightKg,
          suggestedReps: prog.reps,
          repRange: prog.repRange,
          isEstimate: prog.isEstimate ?? false,
        };
      }

      // No matched exercise — try muscle-group estimation from name alone
      const estimated = estimateWeightForNewExercise(ex.exerciseName, db);
      const classification = classifyExercise(ex.exerciseName);
      const repRange = getRepRange(classification);
      return {
        ...ex,
        progression: null,
        suggestedWeightKg: estimated,
        suggestedReps: repRange.min + Math.floor((repRange.max - repRange.min) / 2),
        repRange,
        isEstimate: estimated > 0,
      };
    });

    // Compute cardio plan info for current week
    let cardio: { week: number; sessions: number[]; completedThisWeek: number } | null = null;
    if (program.cardioPlan) {
      const plan = program.cardioPlan as { week: number; sessions: number[] }[];
      const today = localDate();
      const daysSinceStart = daysBetween(active.startDate.slice(0, 10), today);
      const currentWeek = Math.min(Math.floor(daysSinceStart / 7) + 1, plan.length);
      const weekPlan = plan.find(p => p.week === currentWeek);

      if (weekPlan) {
        // Count cardio workouts this calendar week (Mon-Sun)
        const mondayStr = mondayOf(today);

        // Select names and filter in JS: CARDIO_PATTERN is the one rule, and
        // a workout with two cardio exercises still counts once.
        const performed = db.all<{ id: number; name: string }>(sql`
          SELECT DISTINCT w.id AS id, e.name AS name
          FROM workouts w
          JOIN workout_exercises we ON we.workout_id = w.id
          JOIN exercises e ON we.exercise_id = e.id
          WHERE w.date >= ${mondayStr}
            AND ${PERFORMED_EXERCISE()}
        `);
        // An imported program may call its exercise just "Cardio", which the
        // shared pattern doesn't match; keep counting those.
        const cardioWorkouts = new Set(
          performed.filter((r) => CARDIO_PATTERN.test(r.name) || /\bcardio\b/i.test(r.name)).map((r) => r.id),
        );

        cardio = {
          week: currentWeek,
          sessions: weekPlan.sessions,
          completedThisWeek: cardioWorkouts.size,
        };
      }
    }

    return {
      program: { id: program.id, name: program.name },
      dayIndex: active.currentDayIndex,
      totalDays: days.length,
      day: { ...currentDay, exercises: enriched },
      cardio,
    };
  });

  // Advance to the next day in the program
  app.post('/programs/active/advance', async (_req, reply) => {
    const active = db.select().from(schema.activeProgram).get();
    if (!active) return reply.status(404).send({ error: 'No active program' });

    const days = db.select().from(schema.programDays)
      .where(eq(schema.programDays.programId, active.programId))
      .all();

    // Nothing to advance in a program with no days; leave the pointer as it is.
    if (days.length === 0) return { dayIndex: 0, totalDays: 0 };

    const nextIndex = (active.currentDayIndex + 1) % days.length;
    db.update(schema.activeProgram)
      .set({ currentDayIndex: nextIndex })
      .where(eq(schema.activeProgram.id, active.id))
      .run();

    return { dayIndex: nextIndex, totalDays: days.length };
  });
}
