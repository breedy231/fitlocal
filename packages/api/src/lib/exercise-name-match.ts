import { sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schemaTypes from '../schema/index.js';

type DB = BetterSQLite3Database<typeof schemaTypes>;

/** An exercise a free-text name can be matched to, with its history size. */
export interface MatchCandidate {
  id: number;
  name: string;
  workouts: number;
}

/**
 * All exercises with the number of distinct workouts each appears in
 * (0 for never-logged). Used as the candidate list for fuzzyMatchExercise.
 */
export function loadMatchCandidates(db: DB): MatchCandidate[] {
  return db.all<MatchCandidate>(sql`
    SELECT e.id, e.name, COUNT(DISTINCT we.workout_id) as workouts
    FROM exercises e
    LEFT JOIN workout_exercises we ON we.exercise_id = e.id
    GROUP BY e.id
  `);
}

const LEADING_PREFIX = /^(barbell|dumbbell|cable|machine|smith machine|ez bar|flat|seated|standing|weighted)\s+/;

// Normalize exercise name for fuzzy matching: lowercase, strip parentheticals, common prefixes, plurals
export function normalizeExName(name: string): string {
  let n = name
    .toLowerCase()
    .replace(/\(.*?\)/g, '') // remove parentheticals
    .trim(); // so a padded name or a leading parenthetical doesn't hide the prefix
  // Strip every leading prefix word ("seated cable row" -> "row"), so stacked
  // prefixes and a bare name normalize alike.
  let stripped = n.replace(LEADING_PREFIX, '');
  while (stripped !== n) {
    n = stripped;
    stripped = n.replace(LEADING_PREFIX, '');
  }
  return n
    .replace(/\s+(barbell|dumbbell|cable|machine)\s*/g, ' ')
    .replace(/\bdeadlifts\b/g, 'deadlift')
    .replace(/\bsquats\b/g, 'squat')
    .replace(/\bcurls\b/g, 'curl')
    .replace(/\braises\b/g, 'raise')
    // No \b on purpose: "Hyperextensions" must still become "hyperextension".
    // The other plurals are whole-word only so "arrows"/"compresses" stay intact.
    .replace(/extensions/g, 'extension')
    .replace(/\bpresses\b/g, 'press')
    .replace(/\brows\b/g, 'row')
    .replace(/\s+/g, ' ')
    .trim();
}

// Find best matching exercise from DB by fuzzy name comparison.
// 1. A candidate whose normalized name equals the query's wins (most history first).
// 2. Otherwise word overlap: both names are split into words longer than 2 chars,
//    score = shared / max(word counts), and a candidate needs score >= 0.5 AND
//    2+ shared words. So "Chest Press" never links to "Leg Press", and a one-word
//    name ("Deadlift", "Squat") never fuzzy-links to a longer one ("Romanian
//    Deadlift", "Back Squat"): different lifts keep separate history. Those link
//    only by the exact normalized match above. No synonym table either:
//    "Overhead Press" and "Military Press" stay apart.
//    Higher score wins; equal scores go to the one with more workout history.
// Never guesses: no acceptable candidate is null, however much history a rejected one has.
export function fuzzyMatchExercise(name: string, allExercises: MatchCandidate[]): MatchCandidate | null {
  const norm = normalizeExName(name);
  if (!norm) return null;

  // Collect all normalized matches
  const exactNormMatches = allExercises.filter(ex => normalizeExName(ex.name) === norm);
  if (exactNormMatches.length > 0) {
    // Prefer the one with most workout history
    exactNormMatches.sort((a, b) => b.workouts - a.workouts);
    return exactNormMatches[0];
  }

  // Fuzzy: word overlap scoring, with history as tiebreaker
  const normWords = norm.split(' ').filter(w => w.length > 2);
  let bestMatch: MatchCandidate | null = null;
  let bestScore = 0;
  let bestWorkouts = 0;

  for (const ex of allExercises) {
    const exNorm = normalizeExName(ex.name);
    const exWords = exNorm.split(' ').filter(w => w.length > 2);
    const overlap = normWords.filter(w => exWords.includes(w)).length;
    const score = overlap / Math.max(normWords.length, exWords.length);
    const enoughShared = overlap >= 2;
    if (score >= 0.5 && enoughShared && (score > bestScore || (score === bestScore && ex.workouts > bestWorkouts))) {
      bestScore = score;
      bestMatch = ex;
      bestWorkouts = ex.workouts;
    }
  }

  return bestMatch;
}

/**
 * The rule for linking an imported PDF program's exercise name to a local
 * exercise. Stricter than the JSON import, on purpose: a never-logged exercise
 * is only linked when its name is exact.
 *
 * 1. An exact (case-insensitive) name with history wins; among several the one
 *    with the most history.
 * 2. Otherwise a fuzzy match wins only if it has more history than the exact
 *    match (or the exact match is absent: then it needs any history at all).
 * 3. Otherwise the exact match, or null.
 *
 * Does not reorder `candidates`.
 */
export function matchForPdfImport(name: string, candidates: MatchCandidate[]): MatchCandidate | null {
  const lower = name.toLowerCase();
  const exact = candidates
    .filter(c => c.name.toLowerCase() === lower)
    .sort((a, b) => b.workouts - a.workouts)[0] ?? null;
  if (exact && exact.workouts > 0) return exact;
  const fuzzy = fuzzyMatchExercise(name, candidates);
  if (fuzzy && fuzzy.workouts > (exact?.workouts ?? 0)) return fuzzy;
  return exact;
}
