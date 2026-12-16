import { sql, type SQL } from 'drizzle-orm';

// The ONE definition of how much a set counts toward volume.
//
// An assisted lift is logged with a negative weight_kg (the assistance). It is
// work done, but it must never subtract from volume, so a set counts
// reps x weight x multiplier only when the weight is above 0, and 0 otherwise
// (Brendan, 2026-12-15). Every query and loop that sums volume uses these, so
// the rule cannot drift between files. Warm-up, cardio and performed-set
// filtering stay with the caller.

/** Raw SQL text: one set's volume in kg. `alias` is the sets table alias. NULL reps or multiplier gives NULL. */
export function setVolumeSql(alias = 's'): string {
  if (!/^[a-z][a-z0-9_]*$/i.test(alias)) throw new Error(`bad SQL alias: ${alias}`);
  return `(CASE WHEN ${alias}.weight_kg > 0 THEN ${alias}.reps * ${alias}.weight_kg * ${alias}.multiplier ELSE 0 END)`;
}

/** Drizzle fragment of `setVolumeSql`, for `sql\`...\`` templates. */
export const SET_VOLUME = (alias = 's'): SQL => sql.raw(setVolumeSql(alias));

/**
 * JS twin of `setVolumeSql`, for rows already loaded. Agrees with the SQL on
 * non-NULL inputs. On NULL it differs by design: the SQL gives NULL (SUM drops
 * the set) where this counts NULL reps as 0 and a NULL multiplier as 1, as the
 * recovery code always did. The multiplier column defaults to 1.0.
 */
export function setVolumeKg(
  reps: number | null,
  weightKg: number | null,
  multiplier: number | null,
): number {
  return weightKg != null && weightKg > 0 ? (reps ?? 0) * weightKg * (multiplier ?? 1) : 0;
}
