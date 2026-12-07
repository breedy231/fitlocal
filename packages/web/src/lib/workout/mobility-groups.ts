import { isMobilityName } from './exercise-kind';

type Named = { exercise?: { name: string } | null };

/** A stretch, mobility or foam-roll move (MOBILITY_PATTERN). No name counts as a lift. */
export function isMobilityExercise(ex: Named): boolean {
  return !!ex.exercise?.name && isMobilityName(ex.exercise.name);
}

/**
 * The log page shows logged mobility moves in their own collapsed section,
 * apart from the working lifts. Each side keeps the workout's original order.
 */
export function splitMobility<E extends Named>(exercises: E[]): { mobility: E[]; working: E[] } {
  const mobility: E[] = [];
  const working: E[] = [];
  for (const ex of exercises) (isMobilityExercise(ex) ? mobility : working).push(ex);
  return { mobility, working };
}
