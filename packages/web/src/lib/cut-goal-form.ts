import type { UserGoals } from 'fitlocal-shared';

export interface CutGoalFields {
  maintenance: string;
  targetCal: string;
  protein: string;
  weightLbs: string;
}

// Labels as shown in the Cut Phase card, in card order.
// `ok` says whether a number is acceptable; `message` is shown when it isn't.
// Daily Target and Goal Weight refuse 0 (a mistyped 0 must not save).
const FIELDS: { key: keyof CutGoalFields; ok: (n: number) => boolean; message: string }[] = [
  { key: 'maintenance', ok: (n) => n >= 0, message: 'Maintenance must be 0 or more.' },
  { key: 'targetCal', ok: (n) => n >= 1, message: 'Daily Target must be 1 or more.' },
  { key: 'protein', ok: (n) => n >= 0, message: 'Protein Target must be 0 or more.' },
  { key: 'weightLbs', ok: (n) => n > 0, message: 'Goal Weight must be more than 0.' },
];

/**
 * Checks the four cut-goal number inputs before saving. Empty fields are fine
 * (they save as null). Returns a plain sentence for the first bad field in card
 * order, or null when every field is fine.
 */
export function cutGoalsError(fields: CutGoalFields): string | null {
  for (const { key, ok, message } of FIELDS) {
    const raw = fields[key].trim();
    if (raw === '') continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || !ok(n)) return message;
  }
  return null;
}

/** All six Cut Phase inputs as text, in card order. */
export interface CutForm extends CutGoalFields {
  startDate: string;
  endDate: string;
}

/** PUT /goals body for the Cut Phase card; only the keys that changed are present. */
export interface CutGoalsPatch {
  maintenanceCalories?: number | null;
  targetCalories?: number | null;
  targetProteinG?: number | null;
  targetWeightKg?: number | null;
  cutStartDate?: string | null;
  cutEndDate?: string | null;
}

export const CUT_FORM_KEYS: (keyof CutForm)[] = [
  'maintenance',
  'targetCal',
  'protein',
  'weightLbs',
  'startDate',
  'endDate',
];

// Same factors the card has always used.
const KG_TO_LBS = 2.20462;
const LBS_TO_KG = 1 / KG_TO_LBS;

/** The form text for saved goals: goal weight in whole pounds, empty text for null. */
export function cutFormFrom(goals: UserGoals | null | undefined): CutForm {
  return {
    maintenance: goals?.maintenanceCalories?.toString() ?? '',
    targetCal: goals?.targetCalories?.toString() ?? '',
    protein: goals?.targetProteinG?.toString() ?? '',
    weightLbs: goals?.targetWeightKg ? Math.round(goals.targetWeightKg * KG_TO_LBS).toString() : '',
    startDate: goals?.cutStartDate ?? '',
    endDate: goals?.cutEndDate ?? '',
  };
}

/**
 * Like `cutGoalsPatch`, but compared with the form text the card started from
 * (the card moves that starting point field by field, and after a save it is
 * the text just saved, which is not always `cutFormFrom` of anything).
 */
export function cutPatchFromStart(form: CutForm, start: CutForm): CutGoalsPatch {
  const text = (f: CutForm, k: keyof CutForm) => f[k].trim();
  const changed = (k: keyof CutForm) => text(form, k) !== text(start, k);
  const patch: CutGoalsPatch = {};
  if (changed('maintenance')) patch.maintenanceCalories = form.maintenance.trim() ? parseInt(form.maintenance) : null;
  if (changed('targetCal')) patch.targetCalories = form.targetCal.trim() ? parseInt(form.targetCal) : null;
  if (changed('protein')) patch.targetProteinG = form.protein.trim() ? parseFloat(form.protein) : null;
  if (changed('weightLbs')) patch.targetWeightKg = form.weightLbs.trim() ? parseFloat(form.weightLbs) * LBS_TO_KG : null;
  if (changed('startDate')) patch.cutStartDate = form.startDate.trim() || null;
  if (changed('endDate')) patch.cutEndDate = form.endDate.trim() || null;
  return patch;
}

/**
 * Body for PUT /goals with only the fields whose text differs from the form
 * filled from `goals`. An emptied field is null. PUT /goals leaves a missing
 * key alone, so saving one target can't change another. The card itself uses
 * `cutPatchFromStart`; this is the same rule for goals as loaded.
 */
export function cutGoalsPatch(form: CutForm, goals: UserGoals | null | undefined): CutGoalsPatch {
  return cutPatchFromStart(form, cutFormFrom(goals));
}
