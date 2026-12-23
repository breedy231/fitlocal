/**
 * Pick which gym profile the generate page should use.
 * Keeps the stored id only if that profile still exists; a deleted profile
 * falls back to the first one (what the pills show), and an empty list gives 0.
 */
export function pickProfileId(profiles: { id: number }[], storedId: number): number {
  if (profiles.some((p) => p.id === storedId)) return storedId;
  return profiles[0]?.id ?? 0;
}
