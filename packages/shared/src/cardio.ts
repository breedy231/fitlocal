/**
 * Canonical cardio exercise name pattern.
 *
 * \b word boundaries are required — bare "run" matches inside "crunch". For the
 * same reason whole words are matched, not stems: "running" (not "run", which
 * hits crunch), "rowing"/"rower" (not "row", which hits every barbell/cable
 * row), "swimming" (not "swim", which hits "TRX Swimmer Pull"), "cycling" (not
 * "cycl", which hits "Bicycle Crunch"). "stair" must precede stepper/climber so
 * "Mountain Climber" stays strength. "walking" is excluded when "lunge" comes
 * later in the name, so "Walking Lunge" and "Walking Dumbbell Lunge" stay leg
 * exercises ("Walkout" never matches "walking"). "Bike Crunch" is a core exercise.
 *
 * Single source of truth — imported by:
 *   - packages/web/src/routes/log/[id]/+page.svelte
 *   - packages/web/src/routes/history/+page.svelte
 *   - packages/web/src/routes/history/[id]/edit/+page.svelte
 *   - packages/api/src/lib/generator.ts
 *   - packages/api/src/routes/generate.ts
 */
export const CARDIO_PATTERN =
  /\b(?:treadmill|elliptical|cycling|rowing|rower|stair\s*(?:stepper|climber|master)|bike(?!\s+crunch)|jog(?:ging)?|sprinting|running|swimming|hiking|walking(?!.*\blunge))\b/i;

/**
 * Cardio that loads the calves and shins hard (running, jogging, sprinting).
 * Lean-out mode leaves these out so cardio doesn't eat into lifting recovery,
 * and to protect the lower legs. Apply it only to names that already match
 * CARDIO_PATTERN. Same rule: whole words with \b boundaries.
 */
export const HIGH_IMPACT_CARDIO_PATTERN = /\b(?:running|jog(?:ging)?|sprinting)\b/i;
