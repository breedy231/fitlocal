# 15: Keep page headers clear of the floating Settings gear

## Goal

On phones, `+layout.svelte` puts a Settings gear at `fixed top-3 right-4 z-20`
(about 36px square, `md:hidden`). Pages whose top row has content on the right
end slide under it. Seen at 390px: the date in the workout log header is cut
to "12/7/" and the routines page's "+ New Routine" button is half covered.
Give those header rows right padding on phones only, the way the Coach page
already does (`assistant/+page.svelte` header: `pr-14 md:pr-4`).

## Scope

In: the first header row (the `flex ... justify-between` or `ml-auto` row that
holds the `<h1>`) of these pages. Add right padding below `md` only, so nothing
on the right end sits under the gear at 390px:
- `routes/log/[id]/+page.svelte` (the date span)
- `routes/routines/+page.svelte` (+ New Routine)
- `routes/history/+page.svelte` (Edit / + Log Workout)
- `routes/achievements/+page.svelte` (the unlocked count)
- `routes/history/[id]/edit/+page.svelte` and `routes/history/new/+page.svelte`
  (their right spacer `w-12` div; check if the gear covers anything there,
  and pad only if it does)

Also check every other `routes/**/+page.svelte` whose top row has right-side
content and apply the same fix. List each one you change in the commit body.

Out (do not touch):
- The gear itself: its position, size, z-index or styling in `+layout.svelte`.
- Desktop (`md:` and up). The gear is hidden there, so no desktop padding may change.
- The Coach page (already fixed).
- Any other layout or spacing.

## Behavior

- At 390px and 430px wide, no text or button in a page's top row overlaps the gear.
- Long dates (for example "12/31/2026") still fit on one line next to "Workout".
- At `md` and wider, pages look exactly as before.

## Done when

- Each listed page's header row has a phone-only right padding class
  (`pr-12 md:pr-0` or equivalent; match the Coach page's approach).
- `npm run build`, web tests and `svelte-check` pass.
- The report lists every page changed, and says the screen was not checked
  in a browser (the morning review does the 390px look).
