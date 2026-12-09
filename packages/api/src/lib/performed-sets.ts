import { sql, type SQL } from 'drizzle-orm';

// The ONE definition of "this set was actually performed".
//
// A generated workout creates its sets up front (suggested reps/weight,
// completed = 0) and the lifter ticks each one as it is done. A set that was
// never ticked is a plan, not a performance: it must not become "last time",
// drive the progress/deload decision, set a PR, or count toward volume,
// recovery, reports or the HealthKit export.
//
// Every query that reads sets as work done uses these fragments, so the rule
// cannot drift between files. Queries that list planned work (the live log
// page, the history detail/edit view) deliberately do NOT use them.
//
// Writers must keep the flag honest: anything recorded after the fact
// (back-log, CSV/Obsidian import, Apple ingest, a set added while editing
// history) is saved completed = 1.

/** Raw SQL text for `sqlite.prepare()` strings. `alias` is the sets table alias. */
export function performedSetSql(alias = 's'): string {
  if (!/^[a-z][a-z0-9_]*$/i.test(alias)) throw new Error(`bad SQL alias: ${alias}`);
  return `${alias}.completed = 1`;
}

/** Drizzle fragment: `AND ${PERFORMED_SET()}` (or inside a LEFT JOIN's ON). */
export function PERFORMED_SET(alias = 's'): SQL {
  return sql.raw(performedSetSql(alias));
}

/** Raw SQL text: the workout has at least one performed set. `alias` is the workouts table alias. */
export function performedWorkoutSql(alias = 'w'): string {
  if (!/^[a-z][a-z0-9_]*$/i.test(alias)) throw new Error(`bad SQL alias: ${alias}`);
  return `EXISTS (SELECT 1 FROM workout_exercises pwe JOIN sets ps ON ps.workout_exercise_id = pwe.id WHERE pwe.workout_id = ${alias}.id AND ${performedSetSql('ps')})`;
}

/** Drizzle fragment: a workout counts as done only once one of its sets is performed. */
export function PERFORMED_WORKOUT(alias = 'w'): SQL {
  return sql.raw(performedWorkoutSql(alias));
}

/** Raw SQL text: this workout_exercise has at least one performed set. */
export function performedExerciseSql(alias = 'we'): string {
  if (!/^[a-z][a-z0-9_]*$/i.test(alias)) throw new Error(`bad SQL alias: ${alias}`);
  return `EXISTS (SELECT 1 FROM sets ps WHERE ps.workout_exercise_id = ${alias}.id AND ${performedSetSql('ps')})`;
}

export function PERFORMED_EXERCISE(alias = 'we'): SQL {
  return sql.raw(performedExerciseSql(alias));
}
