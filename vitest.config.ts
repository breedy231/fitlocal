import { defineConfig } from 'vitest/config';

// Running `npx vitest run packages/api/src/...` from the repo root would
// otherwise find no config, skip packages/api/test-setup.ts and open the real
// <repo>/fitlocal.db. Delegate to each package's own config instead.
export default defineConfig({
  test: {
    projects: ['packages/api', 'packages/web'],
  },
});
