# a18: Injury card search ignores old answers

No dependencies. Edits `packages/web/src/lib/InjuryCard.svelte` and
`lib/InjuryCard.component.test.ts`.

## Goal

The result list under the injury card's exercise search always matches what is in
the box.

## Today (read in the code)

`runSearch` assigns whatever answer arrives last, so a slow answer for older text
replaces a newer one, and can bring the list back after `addTo` cleared it. A
search still waiting on its timer also runs after `addTo`.

`lib/settings/ExclusionsCard.svelte` already solves this with `createLatestGuard`
from `$lib/latest-request`.

## Scope

1. In `runSearch`, call `begin()` first (also for empty text) and apply the answer
   or the error only if still the latest.
2. In `addTo`, clear `searchTimeout` and call `begin()`.

Out of scope: the preview request, button sizes, the Exclusions card, the API.

## Tests

- Two searches, the first answering last: the second's results stay (fails before).
- Pick a result while another search is on its way: the list stays empty after that
  answer arrives (fails before).
- Empty the box while a search is on its way: no results appear.

## Done when

New tests fail before and pass after; the check list in `NIGHT_SHIFT.md` passes,
including `svelte-check`.
