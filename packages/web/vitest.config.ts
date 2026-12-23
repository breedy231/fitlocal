import { sveltekit } from '@sveltejs/kit/vite';
import { svelteTesting } from '@testing-library/svelte/vite';
import { defineConfig } from 'vitest/config';
import { kitOptions } from './kit.config.ts';

// Separate from vite.config.ts so tests don't pick up the dev server's
// HTTPS/proxy setup. The sveltekit() plugin resolves $app/* and compiles
// .svelte.ts runes modules (api.ts imports api-cache.svelte.ts).
//
// Two projects: plain unit tests run in node as before; component tests
// (`*.component.test.ts`) run in jsdom, where Svelte must resolve to its
// browser build (`mount` doesn't exist in the server build). The browser
// condition is set on the component project only, so it can't change how the
// node tests resolve anything.
export default defineConfig({
  plugins: [sveltekit(kitOptions)],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.component.test.ts'],
          globals: false,
        },
      },
      {
        extends: true,
        plugins: [svelteTesting()],
        resolve: { conditions: ['browser'] },
        test: {
          name: 'component',
          environment: 'jsdom',
          include: ['src/**/*.component.test.ts'],
          globals: false,
        },
      },
    ],
  },
});
