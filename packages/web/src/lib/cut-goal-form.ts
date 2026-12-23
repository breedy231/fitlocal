export interface CutGoalFields {
  maintenance: string;
  targetCal: string;
  protein: string;
  weightLbs: string;
}

// Labels as shown in the Cut Phase card, in card order.
const FIELDS: { key: keyof CutGoalFields; label: string }[] = [
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'targetCal', label: 'Daily Target' },
  { key: 'protein', label: 'Protein Target' },
  { key: 'weightLbs', label: 'Goal Weight' },
];

/**
 * Checks the four cut-goal number inputs before saving. Empty fields are fine
 * (they save as null). Returns a plain sentence for the first bad field in card
 * order, or null when every field is fine.
 */
export function cutGoalsError(fields: CutGoalFields): string | null {
  for (const { key, label } of FIELDS) {
    const raw = fields[key].trim();
    if (raw === '') continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return `${label} must be 0 or more.`;
  }
  return null;
}
