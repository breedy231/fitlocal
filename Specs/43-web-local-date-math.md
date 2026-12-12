# 43: Browser date math stays in local calendar days

## Goal

The web app already has `toLocalDateStr()` (`packages/web/src/lib/dates.ts`),
and most pages use it for "today". Two spots still build a date string with
`toISOString().slice(0, 10)`, which is UTC:

- `packages/web/src/routes/settings/+page.svelte:142`: the default cut end
  date, 84 days after the start date.
- `packages/web/src/routes/reports/+page.svelte:67`: `downsampleWeekly`
  groups health rows by the Monday of their week.

Both build the date at local noon, so in Chicago the result happens to be
right. They are one timezone or one DST edge from being a day off. Move the
arithmetic into tested helpers. No visual change.

## Scope

In:
- Add to `packages/web/src/lib/dates.ts`:
  - `addDaysStr(date: string, days: number): string`: add calendar days to a
    `YYYY-MM-DD` string using local getters (parse as `date + 'T12:00:00'`,
    format with `toLocalDateStr`);
  - `mondayOfStr(date: string): string`: the Monday of the Mon-Sun week that
    holds `date` (Sunday belongs to the week before).
  Both return the input unchanged if it is not `YYYY-MM-DD`.
- Use `addDaysStr(cutStartDate, 84)` in settings and `mondayOfStr(s.date)` in
  `downsampleWeekly`. Same results as today for every Chicago date.
- Tests in `packages/web/src/lib/dates.test.ts`, with `process.env.TZ` set the
  way that file already does: month and year rollover, a leap day, adding 84
  days across the March 8 2026 clock change, `mondayOfStr` for a Monday, a
  Sunday, and the New Year week (`2026-12-31` gives `2026-12-28`;
  `2027-01-03` gives `2026-12-28`), and run the same assertions under
  `TZ=Pacific/Auckland` to prove the result does not depend on the zone.
- Run `cd packages/web && npx svelte-check@4 --threshold error` (two .svelte
  files change).

Out: any other page, the API, layout or copy.

## Done when

New tests pass in both zones, existing web tests pass, svelte-check shows 0
errors, build and lint pass.
