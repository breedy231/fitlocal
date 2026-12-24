import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

// Guard: the API test suite must never open the real dev database.
// test-setup.ts points DATABASE_PATH at a temp file; this imports db.js
// without setting it and checks where SQLite actually opened.
describe('db path in tests', () => {
  it('opens a database under the OS temp dir, not <repo root>/fitlocal.db', async () => {
    const tmp = fs.realpathSync(os.tmpdir());
    const here = path.dirname(fileURLToPath(import.meta.url));
    const repoDb = path.join(fs.realpathSync(path.join(here, '../../..')), 'fitlocal.db');

    // Check the variable first: if setup regressed, importing db.js below would
    // create the real fitlocal.db before any assertion could fail.
    expect(process.env.DATABASE_PATH).toBeTruthy();
    const envDir = fs.realpathSync(path.dirname(path.resolve(process.env.DATABASE_PATH as string)));
    expect(envDir.startsWith(tmp + path.sep)).toBe(true);

    const { sqlite } = await import('./db.js');
    const opened = fs.realpathSync(sqlite.name);

    expect(opened.startsWith(tmp + path.sep)).toBe(true);
    expect(opened).not.toBe(repoDb);
  });
});
