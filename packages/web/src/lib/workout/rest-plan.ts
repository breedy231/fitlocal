// What happens right after a set is ticked done: is it a PR, and which rest
// timer (if any) starts. Pure, so the rules are unit-tested without the page.
import { allSetsDone } from './exercise-ops';
import { isMobilityExercise } from './mobility-groups';
import type { LogExercise, SetData } from './log-types';
import { kgToLbs } from './weight-units';

export const SUPERSET_REST_SECONDS = 30;

/**
 * A ticked set is a PR when its weight beats the all-time best. Warm-ups never
 * count, a weight of 0 or none never counts, and an exercise with no recorded
 * best (first time, cardio, or swapped or added this session) never triggers
 * one. Assisted weights are negative, so -9 beats -14 and any loaded set beats
 * an assisted best.
 */
export function isNewPR(set: Pick<SetData, 'isWarmup' | 'weightKg'>, prWeightKg: number | null | undefined): boolean {
  return !set.isWarmup && !!set.weightKg && prWeightKg != null && set.weightKg > prWeightKg;
}

export interface RestPlan {
  seconds: number;
  label: string;
}

function setLabel(set: SetData): string {
  return `${set.reps ?? '?'} reps × ${kgToLbs(set.weightKg)} lbs`;
}

/**
 * The rest timer to start after a set of `ex` was ticked, or null for none.
 * Between sets of one exercise the label names the next set; after its last set
 * the label names the next unfinished exercise, and there is no timer when the
 * whole workout is done. Supersets always rest 30s; a rest time of 0 disables it.
 */
export function planRest(ex: LogExercise, exercises: LogExercise[]): RestPlan | null {
  const seconds = ex.supersetGroup ? SUPERSET_REST_SECONDS : (ex.restSeconds ?? 60);
  if (seconds <= 0) return null;

  if (!allSetsDone(ex)) {
    const nextSet = ex.sets.find((s) => !s.completed);
    const nextSetIdx = nextSet ? ex.sets.indexOf(nextSet) + 1 : null;
    const exName = ex.exercise?.name ?? 'Exercise';
    return { seconds, label: nextSet && nextSetIdx ? `${exName} — Set ${nextSetIdx}: ${setLabel(nextSet)}` : exName };
  }

  // A rest timer never points at a stretch or foam-roll move.
  const nextEx = exercises.find((e) => e !== ex && !allSetsDone(e) && !isMobilityExercise(e));
  if (!nextEx) return null;
  const firstSet = nextEx.sets.find((s) => !s.completed) ?? nextEx.sets[0];
  const nextName = nextEx.exercise?.name ?? 'Next exercise';
  return { seconds, label: firstSet ? `${nextName}: ${setLabel(firstSet)}` : nextName };
}

/** In a superset, the partner to scroll to after a set, or null when there is none. */
export function nextSupersetPartner<E extends { id: number; supersetGroup?: number | null }>(ex: E, exercises: E[]): E | null {
  if (!ex.supersetGroup) return null;
  const partners = exercises.filter((e) => e.supersetGroup === ex.supersetGroup);
  const next = partners[(partners.indexOf(ex) + 1) % partners.length];
  return next && next.id !== ex.id ? next : null;
}
