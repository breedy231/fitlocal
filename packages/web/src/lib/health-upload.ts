// Size check for the Apple Health export upload in Settings.
//
// The API refuses bodies over HEALTH_IMPORT_MAX_MB (default 25 MB) with a 413
// (packages/api/src/routes/health.ts). This check runs first, so a phone does
// not read a large export into memory and send it only to be refused.
// The server stays the real limit. If HEALTH_IMPORT_MAX_MB is changed in prod,
// change this number too.
export const HEALTH_UPLOAD_MAX_MB = 25;
const MAX_BYTES = Math.floor(HEALTH_UPLOAD_MAX_MB * 1024 * 1024);

/** Error text for a file too big to upload, or null if its size is fine. */
export function healthUploadSizeError(bytes: number): string | null {
  if (bytes <= MAX_BYTES) return null;
  const mb = (bytes / (1024 * 1024)).toFixed(0);
  return `Export is ${mb} MB, over the ${HEALTH_UPLOAD_MAX_MB} MB upload limit. Import it from a computer instead: run \`npx tsx scripts/import-apple-health.mts <export.zip> --apply\` (see HEALTHKIT.md).`;
}
