# 10: Downloads that survive iOS Safari, file pickers reachable by keyboard

## Goal

Two small UI robustness fixes noticed by the first night run. Both are written
so the code change is provable without a browser; **the morning review must
still check them on a phone** (see the end).

## Part 1: defer `URL.revokeObjectURL`

Current: `exportProgram` in `packages/web/src/routes/programs/+page.svelte`
and the download fallback inside `canvas.toBlob` in
`packages/web/src/lib/workout/WorkoutSummary.svelte` both do

```ts
a.click();
URL.revokeObjectURL(url);
```

Revoking in the same tick can cancel the download on iOS Safari.

Wanted: one helper, `packages/web/src/lib/download.ts`:

```ts
/** Save a blob as a file. The object URL is revoked later, not right after the click (iOS Safari cancels the download otherwise). */
export function downloadBlob(blob: Blob, filename: string, revokeDelayMs = 1000): void
```

It creates the object URL, creates an `<a>`, sets `href` and `download`,
clicks it, and revokes the URL inside `setTimeout(..., revokeDelayMs)`.

Use it at both sites above. If
`packages/web/src/routes/routines/+page.svelte` has an `exportRoutine`
function (it exists only once PR #143 is on main), use the helper there too;
if it does not, skip that file. Filenames, blob contents and toasts stay
exactly as they are. Keep the `navigator.share` branch in `WorkoutSummary`
untouched.

Test (`packages/web/src/lib/download.test.ts`, node environment, so stub the
globals with `vi.stubGlobal` for `document` (`createElement` returning a plain
object with a `click` spy) and spy on `URL.createObjectURL` /
`URL.revokeObjectURL`; `vi.useFakeTimers()`; restore everything in
`afterEach`):
- the anchor gets the object URL and the filename, and is clicked once;
- `revokeObjectURL` has **not** been called when `downloadBlob` returns;
- it has not been called at 999ms, and is called once with the same URL at
  1000ms;
- a custom `revokeDelayMs` is respected.

## Part 2: file inputs hidden with `hidden`

Current: these file inputs sit inside a `<label>` and carry `class="hidden"`
(`display: none`), so they cannot be focused with a keyboard or switch
control:
- `packages/web/src/routes/programs/+page.svelte`: "Import PDF", "Import JSON"
- `packages/web/src/routes/settings/+page.svelte`: the `.csv` and `.zip` inputs
- `packages/web/src/routes/routines/+page.svelte`: "Import JSON" (only if
  present, see above)

Confirm the list with
`git grep -n 'type="file"' -- packages/web/src`; every hit with
`class="hidden"` is in scope, nothing else is.

Wanted, for each: on the `<input>`, replace `class="hidden"` with
`class="sr-only"` (Tailwind's visually-hidden utility; the input stays
focusable). On its wrapping `<label>`, add
`relative focus-within:ring-2 focus-within:ring-green-500 rounded-lg` to the
existing classes so focus is visible and the absolutely-positioned input stays
inside the label. Change nothing else: not the handlers, `accept`, `disabled`,
text, or sizes.

## Out of scope

Any other accessibility work; restyling the buttons; the export API.

## Done when

- `git grep -n "revokeObjectURL" -- packages/web/src` hits only `download.ts`
  (and its test).
- `git grep -n 'type="file"' -- packages/web/src | grep 'class="hidden"'`
  finds nothing.
- `download.test.ts` passes; `npx svelte-check@4 --threshold error` clean;
  check list green.

## Morning review (required, not done tonight)

On the iPhone: export a program and confirm the file really saves; save a
workout image from the summary; tap each import button and confirm the file
picker opens and the buttons look unchanged at 430×932. With a keyboard on
desktop: Tab reaches each import button and shows a green ring.
