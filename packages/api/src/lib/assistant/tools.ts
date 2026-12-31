// Assistant tools — executed server-side inside the agentic loop. These are
// what let the assistant ACT (log weight, look up history, suggest swaps)
// rather than just answer. Each executor returns a plain string fed back to
// the model as the tool_result.
import Anthropic from '@anthropic-ai/sdk';
import { sql } from 'drizzle-orm';
import { db } from '../../db.js';
import { lbsToKg, CARDIO_PATTERN } from 'fitlocal-shared';
import { describeSet } from './set-text.js';
import { getMusclesForExercise } from '../recovery.js';
import { PERFORMED_SET } from '../performed-sets.js';
import { localDate } from '../dates.js';
import { likeContains } from '../sql-like.js';
import { saveHealthDay } from '../health-store.js';

const round1 = (n: number) => Math.round(n * 10) / 10;

// Tool definitions sent to the model. Keep this list stable (order + content)
// so prompt caching of the tools block stays valid across turns.
export const ASSISTANT_TOOLS: Anthropic.Tool[] = [
  {
    name: 'log_body_weight',
    description:
      "Record the user's body weight for today. Call this when the user states their current weight (e.g. \"I weighed 181 this morning\"). Weight is in pounds.",
    input_schema: {
      type: 'object',
      properties: {
        lbs: { type: 'number', description: 'Body weight in pounds' },
      },
      required: ['lbs'],
    },
  },
  {
    name: 'get_exercise_history',
    description:
      'Look up the user\'s logged history for a specific exercise (sets, reps, weight, dates) beyond the recent workouts already in context. Use this to answer "what did I bench last month?" or to check progression on a lift.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Exercise name, e.g. "Bench Press" (matched loosely)' },
        limit: { type: 'number', description: 'Max number of past sessions to return (default 5)' },
      },
      required: ['name'],
    },
  },
  {
    name: 'get_swap_suggestions',
    description:
      'Suggest alternative exercises that train the same muscle group as a given exercise. Use when the user wants to substitute a movement (equipment unavailable, injury, variety).',
    input_schema: {
      type: 'object',
      properties: {
        exerciseName: { type: 'string', description: 'The exercise to find substitutes for' },
      },
      required: ['exerciseName'],
    },
  },
];

// Mutating tools must be surfaced to the user. The endpoint reads this set to
// decide whether a tool event should be echoed in the stream.
export const MUTATING_TOOLS = new Set(['log_body_weight']);

// --- executors ---

function logBodyWeight(lbs: number): string {
  if (typeof lbs !== 'number' || !isFinite(lbs) || lbs <= 0) {
    return 'Error: a positive weight in pounds is required.';
  }
  const kg = Math.round(lbsToKg(lbs) * 100) / 100;
  // A tiny weight rounds to 0 kg, which saveHealthDay drops: refuse it rather than claim it was logged.
  if (kg <= 0) return 'Error: a positive weight in pounds is required.';
  const date = localDate();
  // Idempotent upsert by today's date; the day's other columns stay as they are.
  saveHealthDay(db, date, { bodyWeightKg: kg });
  return `Logged body weight: ${round1(lbs)} lbs for ${date}.`;
}

function getExerciseHistory(name: string, limit = 5): string {
  if (!name || typeof name !== 'string') return 'Error: an exercise name is required.';
  const lim = Math.max(1, Math.min(Math.floor(limit) || 5, 20));
  const like = likeContains(name.trim().toLowerCase());

  const match = db.get<{ id: number; name: string }>(
    sql`SELECT id, name FROM exercises WHERE lower(name) LIKE ${like} ESCAPE '\\' ORDER BY length(name) ASC LIMIT 1`
  );
  if (!match) return `No exercise found matching "${name}".`;

  const rows = db.all<{
    date: string;
    reps: number | null;
    weight_kg: number | null;
    duration_seconds: number | null;
    distance_meters: number | null;
  }>(sql`
    SELECT w.date, s.reps, s.weight_kg, s.duration_seconds, s.distance_meters
    FROM sets s
    JOIN workout_exercises we ON s.workout_exercise_id = we.id
    JOIN workouts w ON we.workout_id = w.id
    WHERE we.exercise_id = ${match.id} AND ${PERFORMED_SET()}
    ORDER BY w.date DESC, s.id ASC
  `);
  if (rows.length === 0) return `No logged sets found for ${match.name}.`;

  // Group by date, newest first, cap to `lim` sessions. A set with nothing to
  // say is dropped, and a date left with no sets does not count.
  const byDate = new Map<string, string[]>();
  for (const r of rows) {
    const text = describeSet(match.name, r);
    if (text == null) continue;
    let bucket = byDate.get(r.date);
    if (!bucket) {
      if (byDate.size >= lim) continue;
      bucket = [];
      byDate.set(r.date, bucket);
    }
    bucket.push(text);
  }
  if (byDate.size === 0) return `No logged sets found for ${match.name}.`;

  const lines = [...byDate.entries()].map(([date, sets]) => `${date}: ${sets.join(', ')}`);
  return `History for ${match.name}:\n${lines.join('\n')}`;
}

function getSwapSuggestions(exerciseName: string): string {
  if (!exerciseName || typeof exerciseName !== 'string') return 'Error: an exercise name is required.';
  const like = likeContains(exerciseName.trim().toLowerCase());
  const original = db.get<{ id: number; name: string }>(
    sql`SELECT id, name FROM exercises WHERE lower(name) LIKE ${like} ESCAPE '\\' ORDER BY length(name) ASC LIMIT 1`
  );
  if (!original) return `No exercise found matching "${exerciseName}".`;

  const isCardio = CARDIO_PATTERN.test(original.name);
  const targetMuscles = getMusclesForExercise(original.name);

  const all = db.all<{ id: number; name: string }>(sql`SELECT id, name FROM exercises`);
  const candidates = all
    .filter((e) => e.id !== original.id)
    .filter((e) => {
      const cardio = CARDIO_PATTERN.test(e.name);
      if (isCardio) return cardio; // cardio swaps for cardio only
      if (cardio) return false;
      const muscles = getMusclesForExercise(e.name);
      return muscles.some((m) => targetMuscles.includes(m));
    })
    .map((e) => e.name)
    .sort()
    .slice(0, 8);

  if (candidates.length === 0) return `No good substitutes found for ${original.name}.`;
  return `Substitutes for ${original.name} (same muscle group):\n${candidates.map((n) => `- ${n}`).join('\n')}`;
}

// Dispatch a tool call by name. Returns the tool_result string.
export function executeAssistantTool(name: string, input: Record<string, unknown>): string {
  try {
    switch (name) {
      case 'log_body_weight':
        return logBodyWeight(input.lbs as number);
      case 'get_exercise_history':
        return getExerciseHistory(input.name as string, input.limit as number | undefined);
      case 'get_swap_suggestions':
        return getSwapSuggestions(input.exerciseName as string);
      default:
        return `Error: unknown tool "${name}".`;
    }
  } catch (err) {
    return `Error executing ${name}: ${err instanceof Error ? err.message : String(err)}`;
  }
}

// Short human-readable summary for the streamed `tool` event chip.
export function summarizeToolCall(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'log_body_weight':
      return `logged ${input.lbs} lbs`;
    case 'get_exercise_history':
      return `looked up ${input.name} history`;
    case 'get_swap_suggestions':
      return `found swaps for ${input.exerciseName}`;
    default:
      return name;
  }
}
