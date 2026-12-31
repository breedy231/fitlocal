# a19: Small History, Programs and Report Exclusions buttons reach 44px

No dependencies. a20 edits `history/+page.svelte` after this one.

## Goal

Buttons that delete or remove something are at least 44px tall on a phone
(`CLAUDE.md`).

## Today (read in the code)

- `routes/history/+page.svelte`: the Edit link and Delete button in an open row use
  `py-2` (about 36px).
- `routes/programs/+page.svelte`, program list: export and delete are `w-7 h-7`
  (28px); Activate is `text-xs px-2 py-1`.
- `lib/settings/ExclusionsCard.svelte`: "Remove" is bare `text-xs`; search result
  rows are `py-2`.

## Scope

Size classes and layout only. No handler, text or colour changes.

1. History: `min-h-[44px]` on Edit and Delete, text centred.
2. Programs: `min-h-[44px]` on Activate, `w-11 h-11` on export and delete. The
   actions are now absolutely positioned over the card and would cover the title
   at this size: put them in a row below the card's link, right aligned, and drop
   the `pr-16`. Give the icon buttons `aria-label`s "Export <name>" and
   "Delete <name>".
3. Exclusions: `min-h-[44px]` on search result rows, and `min-h-[44px] px-3` on
   Remove.

The History and Exclusions rows may grow a little. Do not change anything else.

## Tests

Component tests that find each button by role and name and check the 44px classes
(jsdom does no layout): History in `history.component.test.ts`, Programs in a new
`routes/programs/list.component.test.ts` (copy the mocks from
`import.component.test.ts`), Exclusions in its existing component test. In the
Programs test also check that export and delete still call their handlers.

## Done when

New tests fail before and pass after; the check list in `NIGHT_SHIFT.md` passes,
including `svelte-check`.
