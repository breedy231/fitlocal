// Vitest setup: keep every API test off the real dev database.
//
// db.ts opens `DATABASE_PATH`, falling back to <repo root>/fitlocal.db. Several
// test files import it without setting a path, so give them a throwaway file.
// Always overwrite: a value inherited from the shell could be the real DB.
// Tests that set their own DATABASE_PATH in beforeAll still win (it runs later).
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll } from 'vitest';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitlocal-test-'));
process.env.DATABASE_PATH = path.join(dir, 'default.db');

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});
