/**
 * Save a blob as a file. The object URL is revoked later, not right after the
 * click (iOS Safari cancels the download otherwise).
 */
export function downloadBlob(blob: Blob, filename: string, revokeDelayMs = 1000): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), revokeDelayMs);
}
