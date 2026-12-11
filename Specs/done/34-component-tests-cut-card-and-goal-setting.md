# 34: Component tests for the Cut card and the goal-mode setting

## Goal

The cut branch of `packages/web/src/lib/LeanoutCard.svelte` and the
Off / Lean-out / Cut control in `packages/web/src/routes/settings/+page.svelte`
have no component tests; web vitest runs in `node` with no component library.
`@testing-library/svelte` and `jsdom` are now devDependencies of
`packages/web` (added with this spec; do not add other packages — there is
no network at night).

## Scope

In:
- Set up component tests without changing the default environment: put a
  per-file `// @vitest-environment jsdom` comment in each component test
  (vitest is 4.x here; `environmentMatchGlobs` no longer exists). Name them
  `*.component.test.ts`.
- Svelte 5 needs its browser build in jsdom. If mounting fails without it, do
  NOT set `resolve.conditions: ['browser']` at the top level (that changes the
  395+ node tests); split the config with `test.projects` (a `node` project for
  existing tests, a `jsdom` project for `*.component.test.ts` with the browser
  condition). Keep changes to `packages/web/vitest.config.*`.
- Web vitest runs with `globals: false`, so testing-library won't clean up by
  itself: call `cleanup()` in `afterEach`, or use the `svelteTesting()` plugin
  from `@testing-library/svelte/vitest` in the jsdom project only.
- `LeanoutCard`: rendered with a cut status, it shows the Cut heading, the
  weekly rate in lb, "Runs this week: N of 3", and the meal-logging line;
  with a lean-out status, none of the cut-only lines. Feed props/caches the
  way the page does; mock fetches, never hit a network.
- Settings goal control: choosing Cut sends the same request the page sends
  today (`goalMode: 'cut'`, start date) and shows the "Cut mode saved" toast;
  Off and Lean-out likewise. Mock the API layer.
- If spec 32 ran first, its component test may reuse this setup.
- Delete the NIGHT_TODOS.md line that starts
  `- packages/web/src/lib/LeanoutCard.svelte, routes/settings`.

Out: changing either component's behavior. If a test can only pass by
changing the component, stop and report it under NEEDS INPUT.

## Done when

The new tests pass in CI (Node 20), existing 395+ web tests still pass, and
the default environment for other web tests is still `node`.
