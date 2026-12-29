/**
 * Parser for the "Obsidian format" workout block — the same text FitLocal emits
 * for pasting into Obsidian. Turns it back into structured data for import (#35).
 *
 * Units are kept as written (lbs / miles / minutes) and RIR as RIR — the import
 * endpoint converts to the DB's metric + rpe at the boundary.
 *
 * Drafted by the local LLM (qwen3-coder) then corrected: the draft misparsed
 * cardio lines as exercises, applied RIR to only the first set, and never set
 * the warmup flag. This version classifies each line by pattern instead.
 */

export interface ParsedSet {
  reps?: number;
  weightLbs?: number;
  isWarmup?: boolean;
  rir?: number;
  durationMin?: number;
  distanceMi?: number;
}

export interface ParsedExercise {
  name: string;
  sets: ParsedSet[];
}

export interface ParsedWorkout {
  date: string | null;
  notes: string | null;
  exercises: ParsedExercise[];
}

// "3 sets x 8 reps x 135 lbs"  |  "3 sets x 15 reps" (bodyweight)
// The weight may be negative: an assisted machine counts the help as -lbs.
const WORKING_RE = /^(\d+)\s*sets?\s*x\s*(\d+)\s*reps?(?:\s*x\s*(-?[\d.]+)\s*lbs?)?\s*$/i;
// "8 reps x 95 lbs" — a single set line (warmup until the exercise has a working set)
const SINGLE_RE = /^(\d+)\s*reps?\s*x\s*(-?[\d.]+)\s*lbs?\s*$/i;
// "12 reps" alone — one set, no weight
const REPS_ONLY_RE = /^(\d+)\s*reps?\s*$/i;
// "1 reps in reserve" / "2 RIR" / a range "1-2 reps in reserve (note)" (first number wins)
const RIR_RE = /^(\d+)(?:\s*[-–]\s*\d+)?\s*(?:reps?\s+in\s+reserve|rir)\b/i;
// cardio: "48 mins", "4.45 mi"
const MINS_RE = /^([\d.]+)\s*min(?:ute)?s?\b/i;
// cardio time that is not whole minutes: "12:30" (seconds 00-59)
const CLOCK_RE = /^(\d+):([0-5]\d)$/;
const MILES_RE = /^([\d.]+)\s*mi(?:les?)?\b/i;
// lines we intentionally ignore as set data (e.g. "1.0 incline")
// and "?" (the briefing's unknown duration)
const IGNORE_RE = /^(?:[\d.]+\s*incline\b|\?$)/i;
const DATE_RE = /(\d{4}-\d{2}-\d{2})/;

/** Apply an RIR value to the working (non-warmup) sets of an exercise. */
function applyRir(ex: ParsedExercise, rir: number): void {
  for (const set of ex.sets) {
    if (!set.isWarmup && set.reps !== undefined) set.rir = rir;
  }
}

/** True when the set carries only the one cardio field `field` (no reps/weight/other cardio). */
function isCardioOnly(set: ParsedSet, field: 'durationMin' | 'distanceMi'): boolean {
  const other = field === 'durationMin' ? 'distanceMi' : 'durationMin';
  return set[field] !== undefined && set[other] === undefined && set.reps === undefined;
}

export function parseObsidianWorkout(text: string): ParsedWorkout {
  const lines = text.split('\n').map((l) => l.trim());

  let date: string | null = null;
  let notes: string | null = null;
  const exercises: ParsedExercise[] = [];
  let current: ParsedExercise | null = null;

  // First non-empty line is the title (day name and/or date).
  let started = false;
  for (const line of lines) {
    if (!line) continue;

    if (!started) {
      started = true;
      notes = line;
      const m = line.match(DATE_RE);
      date = m ? m[1] : null;
      continue;
    }

    if (IGNORE_RE.test(line)) continue;

    let m: RegExpMatchArray | null;

    if ((m = line.match(WORKING_RE))) {
      const numSets = parseInt(m[1], 10);
      const reps = parseInt(m[2], 10);
      const weightLbs = m[3] !== undefined ? parseFloat(m[3]) : undefined;
      if (!current) current = { name: 'Unknown', sets: [] };
      for (let i = 0; i < numSets; i++) {
        const set: ParsedSet = { reps };
        if (weightLbs !== undefined) set.weightLbs = weightLbs;
        current.sets.push(set);
      }
      continue;
    }

    if ((m = line.match(RIR_RE))) {
      if (current) applyRir(current, parseInt(m[1], 10));
      continue;
    }

    // Cardio: minutes and miles of ONE session are written on two adjacent
    // lines. A duration-only line directly after a distance-only set (or the
    // reverse) completes that set; anything else starts a new set.
    // "M:SS" is the same duration written as a clock: M + SS/60 minutes.
    const clock = line.match(CLOCK_RE);
    const mins = clock ? null : line.match(MINS_RE);
    if (clock || mins) {
      if (current) {
        const last = current.sets[current.sets.length - 1];
        const value = clock ? parseInt(clock[1], 10) + parseInt(clock[2], 10) / 60 : parseFloat(mins![1]);
        if (last && isCardioOnly(last, 'distanceMi')) last.durationMin = value;
        else current.sets.push({ durationMin: value });
      }
      continue;
    }

    if ((m = line.match(MILES_RE))) {
      if (current) {
        const last = current.sets[current.sets.length - 1];
        const value = parseFloat(m[1]);
        if (last && isCardioOnly(last, 'durationMin')) last.distanceMi = value;
        else current.sets.push({ distanceMi: value });
      }
      continue;
    }

    // Any line matching the set grammar is a set of the current exercise,
    // never an exercise name. A "reps x lbs" line is a warmup while the
    // exercise has no working set yet; after one it is a normal set (top set,
    // back-off).
    if ((m = line.match(SINGLE_RE))) {
      if (!current) current = { name: 'Unknown', sets: [] };
      const hasWorking = current.sets.some((s) => !s.isWarmup);
      const set: ParsedSet = { reps: parseInt(m[1], 10), weightLbs: parseFloat(m[2]) };
      if (!hasWorking) set.isWarmup = true;
      current.sets.push(set);
      continue;
    }

    if ((m = line.match(REPS_ONLY_RE))) {
      if (!current) current = { name: 'Unknown', sets: [] };
      current.sets.push({ reps: parseInt(m[1], 10) });
      continue;
    }

    // Anything else starts a new exercise.
    if (current) exercises.push(current);
    current = { name: line, sets: [] };
  }

  if (current) exercises.push(current);
  return { date, notes, exercises };
}
