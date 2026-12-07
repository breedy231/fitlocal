// POST /health/import-apple: size limit (413) and export.xml-only extraction.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { execSync } from 'child_process';
import { Readable } from 'stream';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-health-limit-${randomUUID()}.db`);
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'fitlocal-hk-limit-'));
let app: FastifyInstance;

const REC = (date: string, kcal: number) =>
  ` <Record type="HKQuantityTypeIdentifierDietaryEnergyConsumed" sourceName="Test" unit="kcal" creationDate="${date} 12:00:00 -0600" startDate="${date} 12:00:00 -0600" endDate="${date} 12:00:00 -0600" value="${kcal}"/>`;

// Builds a zip from { relativePath: contents }.
function zipOf(files: Record<string, string | Buffer>): Buffer {
  const dir = path.join(WORK, randomUUID());
  for (const [rel, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
  }
  execSync('zip -q -r export.zip .', { cwd: dir });
  return fs.readFileSync(path.join(dir, 'export.zip'));
}

const xml = (records: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_US">\n${records.join('\n')}\n</HealthData>\n`;

beforeAll(async () => {
  process.env.DATABASE_PATH = TMP_DB;
  process.env.HEALTH_IMPORT_MAX_MB = '0.05'; // ~51 KB
  await import('../migrate.js');
  await import('../db.js');
  const { healthRoutes } = await import('./health.js');
  const { applyErrorHandler } = await import('../lib/http.js');
  app = Fastify({ bodyLimit: 10 * 1024 * 1024 });
  applyErrorHandler(app);
  app.addContentTypeParser('application/zip', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  await app.register(healthRoutes);
  await app.ready();
});

afterAll(async () => {
  delete process.env.HEALTH_IMPORT_MAX_MB;
  await app?.close();
  fs.rmSync(WORK, { recursive: true, force: true });
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

describe('POST /health/import-apple size limit', () => {
  it('rejects an oversized upload with 413 and points to the local script', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/health/import-apple',
      headers: { 'content-type': 'application/zip' },
      payload: Buffer.alloc(200 * 1024, 1),
    });
    expect(res.statusCode).toBe(413);
    const body = res.json();
    expect(body.error).toContain('too large');
    expect(body.error).toContain('scripts/import-apple-health.mts');
  });

  it('rejects an oversized chunked body (no Content-Length) with 413', async () => {
    const big = Buffer.alloc(64 * 1024, 1);
    const stream = Readable.from((function* () { for (let i = 0; i < 8; i++) yield big; })());
    const res = await app.inject({
      method: 'POST',
      url: '/health/import-apple',
      headers: { 'content-type': 'application/zip' },
      payload: stream,
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().error).toContain('scripts/import-apple-health.mts');
  });

  it('still accepts an upload under the limit', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/health/import-apple',
      headers: { 'content-type': 'application/zip' },
      payload: zipOf({ 'apple_health_export/export.xml': xml([REC('2026-11-09', 2100)]) }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().daysProcessed).toBe(1);
  });
});

describe('parseHealthExportZip extracts only export.xml', () => {
  it('reads export.xml and ignores other entries (even decoy ones)', async () => {
    const { parseHealthExportZip } = await import('../lib/health-xml-parser.js');
    const zip = zipOf({
      'apple_health_export/export.xml': xml([REC('2026-11-10', 1800), REC('2026-11-10', 200)]),
      // Decoys that a full extract would write to disk; none may affect the result.
      'apple_health_export/export_cda.xml': '<not-the-export/>',
      'apple_health_export/workout-routes/route_1.gpx': 'x'.repeat(1000),
      'apple_health_export/electrocardiograms/ecg.csv': 'a,b\n1,2\n',
    });
    const { snapshots } = await parseHealthExportZip(zip);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].date).toBe('2026-11-10');
    expect(snapshots[0].calories).toBe(2000);
  });

  it('also accepts a path and a root-level export.xml', async () => {
    const { parseHealthExportZip } = await import('../lib/health-xml-parser.js');
    const zip = zipOf({ 'export.xml': xml([REC('2026-11-11', 2500)]) });
    const p = path.join(WORK, `${randomUUID()}.zip`);
    fs.writeFileSync(p, zip);
    const { snapshots } = await parseHealthExportZip(p);
    expect(snapshots.map((s) => s.calories)).toEqual([2500]);
  });

  it('matches an export.xml inside a folder with wildcard characters in its name', async () => {
    const { parseHealthExportZip } = await import('../lib/health-xml-parser.js');
    const zip = zipOf({ 'Health [old]*?/export.xml': xml([REC('2026-11-12', 2400)]) });
    const { snapshots } = await parseHealthExportZip(zip);
    expect(snapshots.map((s) => s.calories)).toEqual([2400]);
  });

  it('skips a record with an unparseable date instead of failing the import', async () => {
    const { parseHealthExportZip } = await import('../lib/health-xml-parser.js');
    const bad = REC('2026-11-13', 999).replaceAll('2026-11-13 12:00:00 -0600', 'not-a-date');
    const zip = zipOf({ 'apple_health_export/export.xml': xml([bad, REC('2026-11-14', 2300)]) });
    const { snapshots } = await parseHealthExportZip(zip);
    expect(snapshots.map((s) => [s.date, s.calories])).toEqual([['2026-11-14', 2300]]);
  });

  it('throws a clear error when the zip has no export.xml', async () => {
    const { parseHealthExportZip } = await import('../lib/health-xml-parser.js');
    await expect(parseHealthExportZip(zipOf({ 'notes.txt': 'hi' }))).rejects.toThrow('No export.xml found in zip');
  });
});
