import type { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

// SvelteKit 3 takes its options in the sveltekit() plugin call instead of
// svelte.config.js. These are the ones the app build and Vitest both need.
export const kitOptions = {
  preprocess: vitePreprocess(),
  alias: { $lib: 'src/lib' },
} satisfies Parameters<typeof sveltekit>[0];
