// The writes behind "Finish Workout", with the page's side effects injected so
// the ordering and failure rules are unit-tested without the page.
//
// Sets never ticked done would otherwise be saved as done at their planned
// weight/reps and feed reports, PRs and next session's weights, so the page
// asks first (planFinish) and then either removes them or marks them all done.
import type { LogExercise, LogWorkout, SetData } from './log-types';
import { isMobilityExercise } from './mobility-groups';
import type { FinishPlan } from './unfinished-sets';

export interface FinishDeps {
  /** The API client: rejects on failure, resolves (possibly undefined) when accepted or queued offline. */
  request: (path: string, init: { method: string; body?: string }) => Promise<unknown>;
  saveSet: (set: SetData) => Promise<void>;
  markDirty: (set: SetData) => void;
  /** Whether the set holds edits made on this device that the server hasn't confirmed. */
  isDirty: (set: SetData) => boolean;
  /** Drop a deleted set's unsynced-edit mark. */
  forgetSet: (setId: number) => void;
  toastError: (message: string) => void;
}

/** Delete one set. Local state only changes once the delete is accepted or queued. */
export async function deleteSet(exercise: LogExercise, setId: number, deps: Pick<FinishDeps, 'request' | 'forgetSet' | 'toastError'>): Promise<boolean> {
  try {
    await deps.request(`/sets/${setId}`, { method: 'DELETE' });
    exercise.sets = exercise.sets.filter((s) => s.id !== setId);
    deps.forgetSet(setId);
    return true;
  } catch {
    deps.toastError('Failed to delete set');
    return false;
  }
}

/**
 * Delete the unfinished sets (and exercises left with none). Each DELETE is an
 * idempotent write, so offline they queue in order ahead of the finish PUT.
 * Stops at the first failure and returns false; what was already deleted stays
 * deleted.
 */
export async function removeUnfinished(workout: LogWorkout, plan: FinishPlan, deps: FinishDeps): Promise<boolean> {
  for (const exId of plan.removeExerciseIds) {
    try {
      await deps.request(`/workout-exercises/${exId}`, { method: 'DELETE' });
    } catch {
      deps.toastError('Failed to remove unfinished exercise');
      return false;
    }
    const gone = workout.exercises.find((e) => e.id === exId);
    for (const s of gone?.sets ?? []) deps.forgetSet(s.id);
    workout.exercises = workout.exercises.filter((e) => e.id !== exId);
  }
  for (const ex of [...workout.exercises]) {
    for (const setId of plan.removeSetIds) {
      if (ex.sets.some((s) => s.id === setId) && !(await deleteSet(ex, setId, deps))) return false;
    }
  }
  return true;
}

/**
 * Mark every remaining set completed and save each one, then stamp the workout
 * finished. Completing every set keeps the workout from reading as "active"
 * forever to the pre-deploy guard (#73); after a "remove" the strength sets are
 * already done, so this only touches cardio sets. Unticked stretch sets are
 * the exception: they are left unticked (FinishExercise.isMobility), so
 * scripts/check-active-workout.sh can still see such a workout as active until
 * its 45-minute window passes (NIGHT_TODOS.md). Existing notes are kept.
 * Rejects on the first failed write.
 *
 * A set with no unsynced local edits is sent as just `{completed: true}`. The
 * local copy can be stale: the Apple Watch Shortcut writes a cardio set's
 * minutes and distance on the server after this page loaded, and sending the
 * local reps and `distanceMeters: null` back would erase them.
 */
export async function completeAndFinish(workout: LogWorkout, deps: Pick<FinishDeps, 'request' | 'saveSet' | 'markDirty' | 'isDirty'>, now: () => string = () => new Date().toISOString()): Promise<void> {
  for (const ex of workout.exercises) {
    const mobility = isMobilityExercise(ex);
    for (const set of ex.sets) {
      // Unticked stretch sets are left as stored (not ticked, not deleted).
      if (mobility && !set.completed) continue;
      const edited = deps.isDirty(set);
      set.completed = true;
      if (edited) {
        deps.markDirty(set);
        await deps.saveSet(set);
      } else {
        await deps.request(`/sets/${set.id}`, { method: 'PATCH', body: JSON.stringify({ completed: true }) });
      }
    }
  }
  await deps.request(`/workouts/${workout.id}`, {
    method: 'PUT',
    body: JSON.stringify({ notes: workout.notes || 'Completed', endedAt: now() }),
  });
}
