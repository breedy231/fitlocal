// Derived views of the workout on the log page: completion, superset grouping,
// the post-workout summary and which muscles to stretch.
import { isCardioName } from './exercise-kind';
import type { LogExercise } from './log-types';
import { isMobilityExercise } from './mobility-groups';
import type { StretchData } from './StretchPhase.svelte';
import type { ExerciseSummary, WorkoutSummaryData } from './WorkoutSummary.svelte';
import { kgToLbs } from './weight-units';

export function isCardioExercise(ex: { exercise?: { name?: string } }): boolean {
  return isCardioName(ex.exercise?.name ?? '');
}

/**
 * "All done" (the celebration trigger): every strength exercise has sets and
 * all of them are ticked. Cardio and stretch moves neither block nor trigger
 * completion, so a cardio-only or stretch-only workout is never "all done".
 */
export function isAllComplete(exercises: LogExercise[]): boolean {
  const strength = exercises.filter((ex) => !isCardioExercise(ex) && !isMobilityExercise(ex));
  return strength.length > 0 && strength.every((ex) => ex.sets.length > 0 && ex.sets.every((s) => s.completed));
}

export interface ExerciseGroup<E> {
  supersetGroup: number | null;
  exercises: E[];
}

/** Group exercises for display: superset partners are pulled together at the first partner's position. */
export function groupExercises<E extends { supersetGroup?: number | null }>(exercises: E[]): ExerciseGroup<E>[] {
  const groups: ExerciseGroup<E>[] = [];
  const assigned = new Set<number>();
  for (let i = 0; i < exercises.length; i++) {
    if (assigned.has(i)) continue;
    const ex = exercises[i];
    if (ex.supersetGroup) {
      const group: E[] = [];
      exercises.forEach((e, idx) => {
        if (e.supersetGroup === ex.supersetGroup && !assigned.has(idx)) {
          group.push(e);
          assigned.add(idx);
        }
      });
      groups.push({ supersetGroup: ex.supersetGroup, exercises: group });
    } else {
      assigned.add(i);
      groups.push({ supersetGroup: null, exercises: [ex] });
    }
  }
  return groups;
}

/**
 * Post-workout summary. Every set counts (the summary is built after Finish
 * has marked them done), cardio sets included; cardio adds no volume because
 * it carries no weight.
 */
export function computeSummary(exercises: LogExercise[], startTime: number, now: number): WorkoutSummaryData {
  let totalSets = 0;
  let totalVolumeLbs = 0;
  let prCount = 0;
  const summaries: ExerciseSummary[] = [];

  for (const ex of exercises) {
    let exSets = 0;
    let exTotalWeight = 0;
    let bestSetLbs = 0;
    let bestReps = 0;
    let hasBest = false;
    let hasPR = false;
    let rirSum = 0;
    let rirCount = 0;
    for (const set of ex.sets) {
      totalSets++;
      exSets++;
      const weightLbs = kgToLbs(set.weightKg);
      // An assisted set (negative weight) adds no volume.
      totalVolumeLbs += Math.max(0, weightLbs) * (set.reps ?? 0);
      exTotalWeight += weightLbs;
      // Weight 0 or none is never the best; a negative best (assisted) is replaced by less help.
      if (weightLbs !== 0 && (!hasBest || weightLbs > bestSetLbs)) { hasBest = true; bestSetLbs = weightLbs; bestReps = set.reps ?? 0; }
      if (set.isPR) hasPR = true;
      if (set.rpe != null) { rirSum += (10 - set.rpe); rirCount++; }
    }
    if (hasPR) prCount++;
    summaries.push({
      name: ex.exercise?.name ?? 'Exercise',
      sets: exSets,
      avgWeightLbs: exSets > 0 ? Math.round(exTotalWeight / exSets) : 0,
      bestSetLbs,
      bestReps,
      isPR: hasPR,
      avgRir: rirCount > 0 ? Math.round(rirSum / rirCount * 10) / 10 : null,
    });
  }

  const durationMin = Math.round((now - startTime) / 60000);
  return { totalSets, totalVolumeLbs: Math.round(totalVolumeLbs), exerciseCount: exercises.length, durationMin, prCount, exercises: summaries };
}

const PUSH_KEYWORDS = /bench|shoulder press|fly|push.?up|tricep|kickback|dip|lateral raise|overhead press|chest/i;
const PULL_KEYWORDS = /row|pull.?up|pulldown|lat pull|curl|bicep|face pull|rear delt|deadlift/i;
const LEGS_KEYWORDS = /squat|lunge|leg press|leg curl|leg extension|hip thrust|calf|glute|hamstring|bulgarian/i;

const LEG_MUSCLES = ['quads', 'hamstrings', 'glutes', 'calves'];

/**
 * Muscles to stretch for this workout: the exercises' own muscle data when any
 * exists, otherwise a push / pull / legs guess from the exercise names.
 */
export function workoutMuscles(exercises: { exercise: { name?: string; primaryMuscles?: unknown } }[]): string[] {
  const muscles = new Set<string>();
  for (const ex of exercises) {
    let pm = ex.exercise.primaryMuscles;
    // primaryMuscles may be a JSON string from SQLite — parse it
    if (typeof pm === 'string') {
      try { pm = JSON.parse(pm); } catch { pm = []; }
    }
    if (Array.isArray(pm)) {
      for (const m of pm) {
        if (typeof m === 'string' && m.length > 1) muscles.add(m);
      }
    }
  }
  if (muscles.size > 0) return [...muscles];

  // Infer split from exercise names when muscle data is empty
  let pushScore = 0, pullScore = 0, legScore = 0;
  for (const ex of exercises) {
    const n = ex.exercise?.name ?? '';
    if (PUSH_KEYWORDS.test(n)) pushScore++;
    if (PULL_KEYWORDS.test(n)) pullScore++;
    if (LEGS_KEYWORDS.test(n)) legScore++;
  }
  if (legScore > pushScore && legScore > pullScore) return LEG_MUSCLES;
  if (pullScore > pushScore && pullScore > legScore) return ['back', 'biceps', 'shoulders'];
  if (pushScore > pullScore && pushScore > legScore) return ['chest', 'shoulders', 'triceps'];
  // Tie or all zero — fall back to legs (most common for generic exercises)
  return LEG_MUSCLES;
}

export const FALLBACK_STRETCHES: StretchData[] = [
  { name: 'Chest Doorway Stretch', duration: 30, muscles: ['chest'], instructions: 'Place forearm on doorframe at 90°, lean forward gently.' },
  { name: 'Cross-Body Shoulder Stretch', duration: 30, muscles: ['shoulders'], instructions: 'Pull one arm across your chest and hold with the other arm.' },
  { name: "Child's Pose", duration: 45, muscles: ['back'], instructions: 'Kneel, sit back on heels, extend arms forward on the floor.' },
];

/** Stretches for these muscles; the fallback list when there are none, the API has none, or it can't be reached. */
export async function loadStretches(muscleGroups: string[], fetchStretches: (path: string) => Promise<StretchData[]>): Promise<StretchData[]> {
  if (muscleGroups.length === 0) return FALLBACK_STRETCHES;
  try {
    const result = await fetchStretches(`/stretches?muscleGroups=${muscleGroups.join(',')}`);
    return result.length > 0 ? result : FALLBACK_STRETCHES;
  } catch {
    return FALLBACK_STRETCHES;
  }
}
