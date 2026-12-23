import { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { db, schema } from '../db.js';
import { generateWorkout, generateFromProgram, cardioDurationSecFor, DAY_TYPE_MUSCLES, NEVER_DONE_DAYS, NO_HISTORY_DAYS_AGO, type ProgramExerciseInput } from '../lib/generator.js';
import { computeProgressionBatch } from '../lib/progression.js';
import { getMusclesForExercise } from '../lib/recovery.js';
import { matchesEquipment, normalizeAvailableEquipment } from '../lib/equipment-match.js';
import { CARDIO_PATTERN, MOBILITY_PATTERN } from 'fitlocal-shared';
import { getActiveRestriction, buildExerciseFilter } from '../lib/injury.js';
import { getTrainingMode } from '../lib/training-mode.js';
import { localDate, addDays } from '../lib/session-window.js';
import { parseStringList } from '../lib/json-list.js';
import { PERFORMED_EXERCISE } from '../lib/performed-sets.js';

// Resolve equipment filter: profileId takes priority, then legacy equipment param
function resolveEquipment(profileId?: string, equipment?: string): string[] | null {
  if (profileId) {
    const profile = db.select().from(schema.equipmentProfiles).where(eq(schema.equipmentProfiles.id, parseInt(profileId))).get();
    if (profile) {
      const equip = profile.availableEquipment as string[] | null;
      return equip && equip.length > 0 ? equip : null;
    }
  }
  // Legacy backward compat
  if (equipment === 'travel') return ['dumbbell', 'bodyweight', 'band', 'trx', 'cardio'];
  return null; // 'full' or default = no restriction
}

function loadActiveProgramExercises(dayType: string): ProgramExerciseInput[] | null {
  const activeRow = db.all<{ program_id: number; current_day_index: number }>(
    sql`SELECT program_id, current_day_index FROM active_program LIMIT 1`
  );
  if (activeRow.length === 0) return null;

  const active = activeRow[0];
  const days = db.all<{ id: number; name: string; day_order: number }>(
    sql`SELECT id, name, day_order FROM program_days WHERE program_id = ${active.program_id} ORDER BY day_order`
  );
  const currentDay = days[active.current_day_index % days.length];
  if (!currentDay || !currentDay.name.toLowerCase().includes(dayType.toLowerCase())) return null;

  const rows = db.all<{ exercise_id: number | null; exercise_name: string; target_sets: number | null; target_reps: string | null; rest_seconds: number | null }>(
    sql`SELECT exercise_id, exercise_name, target_sets, target_reps, rest_seconds FROM program_exercises WHERE program_day_id = ${currentDay.id} ORDER BY display_order`
  );
  if (rows.length === 0) return null;

  return rows.map(r => ({
    exerciseId: r.exercise_id,
    exerciseName: r.exercise_name,
    targetSets: r.target_sets,
    targetReps: r.target_reps,
    restSeconds: r.rest_seconds,
  }));
}

const DEFICIT_WINDOW_DAYS = 7;
const DEFICIT_MIN_DAYS = 3;

// Average daily calorie deficit, as a fraction of maintenance, over the last
// DEFICIT_WINDOW_DAYS complete local days. `today` (America/Chicago, from
// localDate()) is never included: it is still being logged, so a morning
// workout would read breakfast against a full day's maintenance. Only days
// with a calorie value count; with fewer than DEFICIT_MIN_DAYS of them there
// is not enough to call it a deficit and the result is null.
function recentDeficitPct(today: string, maintenance: number): number | null {
  const rows = db.all<{ date: string; calories: number }>(sql`
    SELECT date, calories FROM health_snapshots
    WHERE date >= ${addDays(today, -DEFICIT_WINDOW_DAYS)} AND date < ${today} AND calories > 0
    ORDER BY date, id
  `);
  // One row per date (unique index); the Map is just a lookup.
  const byDate = new Map(rows.map(r => [r.date, r.calories]));
  if (byDate.size < DEFICIT_MIN_DAYS) return null;
  const avgCalories = [...byDate.values()].reduce((a, b) => a + b, 0) / byDate.size;
  return (maintenance - avgCalories) / maintenance;
}

function applyNutritionVolumeReduction(workout: ReturnType<typeof generateWorkout>, today: string): void {
  const goals = db.all<{ maintenance_calories: number | null }>(
    sql`SELECT maintenance_calories FROM user_goals LIMIT 1`
  );
  const maintenance = goals.length > 0 && goals[0].maintenance_calories
    ? goals[0].maintenance_calories
    : (Number(process.env.MAINTENANCE_CALORIES) || 2200);
  const deficitPct = recentDeficitPct(today, maintenance);
  // Graduated: no reduction below 10%, linear up to 20% reduction at 30%+ deficit
  if (deficitPct !== null && deficitPct > 0.10) {
    const volumeMultiplier = 1.0 - Math.min((deficitPct - 0.10) / 0.20, 1.0) * 0.20;
    for (const ex of workout.exercises) {
      // Floor of 2 sets, but never more sets than planned: a one-set cardio
      // block must not become two.
      const floor = Math.min(2, ex.suggestedSets);
      ex.suggestedSets = Math.max(floor, Math.round(ex.suggestedSets * volumeMultiplier));
    }
    workout.volumeReductionPct = Math.round((1.0 - volumeMultiplier) * 100);
  }
}

export async function generateRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { dayType: string; equipment?: string; profileId?: string; supersets?: string; duration?: string } }>(
    '/generate-workout',
    async (req, reply) => {
      const { dayType, equipment = 'full', profileId, supersets: supersetsParam, duration: durationParam } = req.query;
      if (!dayType) {
        return reply.status(400).send({ error: 'dayType query param required (push, pull, legs, upper, lower, or fullbody)' });
      }
      const supersets = supersetsParam !== 'false';
      const durationMinutes = durationParam ? parseInt(durationParam) : undefined;
      const today = localDate();

      const { mode: trainingMode, goal } = getTrainingMode(db, today);
      const programExercises = loadActiveProgramExercises(dayType);

      try {
        const equipmentList = resolveEquipment(profileId, equipment);
        const injury = getActiveRestriction(db);
        const exerciseFilter = buildExerciseFilter(injury);
        const workout = programExercises
          ? generateFromProgram(dayType, programExercises, db, { supersets, trainingMode, goal, exerciseFilter, today })
          : generateWorkout(dayType, equipmentList, db, { supersets, durationMinutes, trainingMode, goal, exerciseFilter, today });
        if (injury) workout.injuryLabel = injury.label;

        // Lean-out takes volume trims from recovery/deload signals only, not
        // from the recent calorie deficit: the deficit is the plan (#132).
        if (trainingMode !== 'leanout') applyNutritionVolumeReduction(workout, today);

        return workout;
      } catch (err: unknown) {
        // The generator's only client mistake is a day type it doesn't know.
        // Anything else is a server fault: rethrow so the shared handler
        // (lib/http.ts) logs it and answers an opaque 500. The generate page
        // toasts `error`, so internal text must not reach it.
        if (err instanceof Error && err.message.startsWith('Unknown day type')) {
          return reply.status(400).send({ error: err.message });
        }
        throw err;
      }
    }
  );

  // Replace a single exercise with an alternative of the same muscle group
  app.get<{
    Querystring: { exerciseId: string; dayType?: string; equipment?: string; profileId?: string; excludeIds?: string; duration?: string };
  }>('/generate-workout/replace', async (req, reply) => {
    const exerciseId = parseInt(req.query.exerciseId);
    const equipmentList = resolveEquipment(req.query.profileId, req.query.equipment || 'full');
    const excludeIds = (req.query.excludeIds || '')
      .split(',')
      .map(s => parseInt(s.trim()))
      .filter(n => !isNaN(n));

    if (!exerciseId) {
      return reply.status(400).send({ error: 'exerciseId is required' });
    }

    // Get the exercise to replace and its muscles
    const original = db.all<{ id: number; name: string }>(
      sql`SELECT id, name FROM exercises WHERE id = ${exerciseId}`
    );
    if (original.length === 0) {
      return reply.status(404).send({ error: 'Exercise not found' });
    }

    const originalName = original[0].name;
    const CARDIO_KEYWORDS = CARDIO_PATTERN;
    const isCardio = CARDIO_KEYWORDS.test(originalName);

    let targetMuscles = getMusclesForExercise(originalName);

    // Fall back to day type muscles if we can't determine muscles from exercise name
    const dayType = req.query.dayType || 'fullbody';
    if (targetMuscles.length === 0 && !isCardio) {
      targetMuscles = DAY_TYPE_MUSCLES[dayType] || DAY_TYPE_MUSCLES.fullbody;
    }

    // Get all exercises and find alternatives with overlapping muscles
    const allExercises = db.all<{ id: number; name: string; rest_seconds: number | null; equipment: string | null; primary_muscles: string | null }>(
      sql`SELECT id, name, rest_seconds, equipment, primary_muscles FROM exercises`
    );

    const excludeSet = new Set([exerciseId, ...excludeIds]);
    // Stretch / foam-roll moves are warm-up and cool-down work, never a swap target.
    for (const e of allExercises) if (MOBILITY_PATTERN.test(e.name)) excludeSet.add(e.id);
    // Swaps never suggest an exercise the active injury restriction rules out.
    const injuryFilter = buildExerciseFilter(getActiveRestriction(db));
    if (injuryFilter) {
      for (const e of allExercises) if (!injuryFilter(e)) excludeSet.add(e.id);
    }

    // Equipment filter helper for this request: subset-match the exercise's
    // required tags against the location's (normalized) available equipment.
    const available = equipmentList && equipmentList.length > 0 ? normalizeAvailableEquipment(equipmentList) : null;
    const matchesEquip = (equipment: string | null) => {
      if (!available) return true;
      return matchesEquipment(parseStringList(equipment), available);
    };

    let candidates;

    if (isCardio) {
      // For cardio: only return other cardio exercises the location can do
      // (matchesEquip is a no-op when no equipment restriction is set).
      candidates = allExercises.filter(e => {
        if (excludeSet.has(e.id)) return false;
        return CARDIO_KEYWORDS.test(e.name) && matchesEquip(e.equipment);
      });
    } else {
      candidates = allExercises.filter(e => {
        if (excludeSet.has(e.id)) return false;
        const muscles = getMusclesForExercise(e.name);
        if (CARDIO_KEYWORDS.test(e.name)) return false;
        return muscles.some(m => targetMuscles.includes(m));
      });

      if (available) {
        candidates = candidates.filter(e => matchesEquip(e.equipment));
      }
    }

    // If no muscle-matched candidates, fall back to any exercise not in exclude list
    if (candidates.length === 0) {
      candidates = allExercises.filter(e => {
        if (excludeSet.has(e.id)) return false;
        if (isCardio) return CARDIO_KEYWORDS.test(e.name) && matchesEquip(e.equipment);
        if (CARDIO_KEYWORDS.test(e.name)) return false;
        if (!matchesEquip(e.equipment)) return false;
        return true;
      });
    }

    if (candidates.length === 0) {
      return reply.status(404).send({ error: 'No alternative exercises found' });
    }

    // Batch-fetch last performed dates and progression for all candidates
    const candidateIds = candidates.map(e => e.id);
    const lastPerformedRows = candidateIds.length > 0
      ? db.all<{ exercise_id: number; last_date: string }>(sql`
          SELECT we.exercise_id, MAX(w.date) as last_date
          FROM workout_exercises we
          JOIN workouts w ON we.workout_id = w.id
          WHERE we.exercise_id IN (${sql.join(candidateIds.map(id => sql`${id}`), sql`, `)})
            AND ${PERFORMED_EXERCISE()}
          GROUP BY we.exercise_id
        `)
      : [];
    const lastDates = new Map(lastPerformedRows.map(r => [r.exercise_id, r.last_date]));

    const progressionMap = computeProgressionBatch(
      candidates.map(e => ({ id: e.id, name: e.name })),
      db
    );

    const cardioDuration = cardioDurationSecFor(req.query.duration ? parseInt(req.query.duration) : undefined);

    const now = Date.now();
    const enriched = candidates.map(e => {
      const lastDate = lastDates.get(e.id);
      // Ranks as NEVER_DONE_DAYS (same as the generator), but the response keeps
      // reporting NO_HISTORY_DAYS_AGO so the UI can say "never" (web days-ago.ts).
      let daysSince = NEVER_DONE_DAYS;
      if (lastDate) {
        daysSince = (now - new Date(lastDate).getTime()) / (1000 * 60 * 60 * 24);
      }

      const prog = progressionMap.get(e.id)!;
      // Same shape the generator gives cardio (generator.ts buildExercise): one
      // set, no weight or rep target, and the planned duration.
      const altIsCardio = CARDIO_PATTERN.test(e.name);

      return {
        id: e.id,
        name: e.name,
        suggestedSets: altIsCardio ? 1 : prog.sets,
        suggestedReps: altIsCardio ? 1 : prog.reps,
        suggestedWeightKg: altIsCardio ? 0 : prog.weightKg,
        lastPerformedDaysAgo: lastDate ? Math.round(daysSince * 10) / 10 : NO_HISTORY_DAYS_AGO,
        isFocus: false,
        isCardio: altIsCardio,
        restSeconds: e.rest_seconds ?? 60,
        progression: altIsCardio ? undefined : prog.directive,
        ...(!altIsCardio && prog.layoffDays != null ? { layoffDays: prog.layoffDays } : {}),
        repRange: altIsCardio ? undefined : { min: prog.repRange.min, max: prog.repRange.max },
        ...(altIsCardio ? { suggestedDurationSec: cardioDuration } : {}),
        // The log page keeps this on the swapped-in exercise (the summary groups by it).
        primaryMuscles: parseStringList(e.primary_muscles),
        _daysSince: daysSince,
      };
    });

    // Sort: most recently performed first, then alphabetically
    enriched.sort((a, b) => {
      if (a._daysSince !== b._daysSince) return a._daysSince - b._daysSince;
      return a.name.localeCompare(b.name);
    });

    const alternatives = enriched.slice(0, 12).map(({ _daysSince, ...rest }) => rest);

    return { alternatives };
  });
}
