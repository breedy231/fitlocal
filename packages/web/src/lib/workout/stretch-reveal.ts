import { isMobilityExercise } from './mobility-groups';

type Named = { exercise?: { name: string } | null };

/**
 * Should adding (or swapping in) this exercise open the log page's collapsed
 * "Warm-up & stretches" section? Yes for a stretch, mobility or foam-roll move,
 * so he sees what he just added; no for a lift, which is not in that section.
 */
export function opensStretchSection(added: Named): boolean {
  return isMobilityExercise(added);
}

/** Smooth scrolling, unless the user has asked their device for less motion. */
export function scrollBehaviorFor(prefersReducedMotion: boolean): ScrollBehavior {
  return prefersReducedMotion ? 'auto' : 'smooth';
}
