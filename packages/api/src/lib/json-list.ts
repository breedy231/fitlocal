/**
 * Read a JSON list stored in a text column (exercises.primary_muscles,
 * secondary_muscles, equipment). Tolerant by design: a bad row must read as
 * "unknown" ([]) rather than 500 every request that touches it. Never throws.
 */
export function parseStringList(raw: unknown): string[] {
  const asStrings = (v: unknown[]): string[] => v.filter((x): x is string => typeof x === 'string');
  if (Array.isArray(raw)) return asStrings(raw);
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? asStrings(v) : [];
  } catch {
    return [];
  }
}
