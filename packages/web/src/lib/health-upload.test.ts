import { describe, expect, it } from 'vitest';
import { HEALTH_UPLOAD_MAX_MB, healthUploadSizeError } from './health-upload';

const MB = 1024 * 1024;

describe('healthUploadSizeError', () => {
  it('allows a file at or under the limit', () => {
    expect(healthUploadSizeError(0)).toBeNull();
    expect(healthUploadSizeError(3 * MB)).toBeNull();
    expect(healthUploadSizeError(HEALTH_UPLOAD_MAX_MB * MB)).toBeNull();
  });

  it('refuses a file one byte over the limit', () => {
    expect(healthUploadSizeError(HEALTH_UPLOAD_MAX_MB * MB + 1)).toMatch(/over the 25 MB upload limit/);
  });

  it('names the file size and the local import script', () => {
    const msg = healthUploadSizeError(130 * MB);
    expect(msg).toMatch(/^Export is 130 MB/);
    expect(msg).toContain('scripts/import-apple-health.mts');
  });
});
