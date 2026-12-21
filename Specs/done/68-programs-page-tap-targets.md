# 68: Active Program banner buttons meet the 44px tap-target minimum

No dependencies. Small UI fix from NIGHT_TODOS.md.

## Goal

On `packages/web/src/routes/programs/+page.svelte`, the Active Program banner
(about lines 143-160) has two thumb targets that are only a line of text tall:
the "Deactivate" button (`text-xs`, no padding) and the "View program" link
(`text-sm`, no padding). On a phone they are hard to hit, and "Deactivate" sits
on the same row as the label, so a miss is easy. Every other tappable control
on the page uses `min-h-[44px]` or `min-h-[48px]`.

## Scope

In, that one file, the banner only:
1. "Deactivate" button: add `min-h-[44px] px-3 -mr-3 flex items-center` (the
   negative margin keeps the visual edge where it is) and `rounded-lg`. Keep the
   text size and colours. Keep the `onclick={deactivate}`.
2. "View program" link: make it `inline-flex items-center min-h-[44px]`, drop
   `mt-2` for `mt-1`. Keep the text and the arrow.
3. Do not change the banner's colours, copy, or the rest of the page. Check the
   banner stays a compact block at 430px: the header row may grow to 44px high,
   that is expected.

Do not add a new test (no existing component test covers this page). Run
`svelte-check` and check there is no `a11y` warning for the two elements.

Out: other pages, the program list cards, a confirmation dialog for Deactivate.

## Done when

Web tests, build, lint and svelte-check pass.
