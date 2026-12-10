# 29: Cut mode in the app (settings, home card, generate page)

## Goal

Let Brendan pick Cut in Settings, and show cut progress where he looks every
day. Needs specs 26-28.

## Scope

In (Svelte 5 runes, must work at 430×932, match existing styles):
- `packages/web/src/routes/settings/+page.svelte`: the lean-out on/off control
  becomes a 3-way choice: **Off / Lean-out / Cut**, keeping the start-date input
  and the "On now / Starts <date> / After re-entry" status text for both modes.
  Saving sends `goalMode: null | 'leanout' | 'cut'`.
- `packages/web/src/lib/LeanoutCard.svelte` (home page): when
  `status.goal === 'cut'`:
  - title "Cut" instead of "Lean-out"; pace label wording for cut
    (`too_slow` = "Too slow, aim for 1-1.5 lb a week").
  - a line "Runs this week: N of 3". Get N from the `/leanout-status` payload:
    add `runsThisWeek` there (API side, reuse spec 28's count function; one
    query).
  - an "Intake" block from `status.intake` (spec 27): if
    `estimatedMaintenance` is set, "Real maintenance ≈ X kcal. Suggested
    target: Y kcal" (show the current target next to it); else "Log every
    meal for 3 weeks to get your real maintenance (N of 21 days logged)" or the
    weigh-in reason in plain words.
  - Lean-out goal: card unchanged.
- `packages/web/src/routes/generate/+page.svelte` (~line 908, the lean-out
  banner): in cut mode say "Cut: lifts stay heavy, run N of 3 this week" using
  the workout's `runsThisWeek`/`runsTarget`.

Out: changing targets from the card (read-only advice), new pages.

## Behavior

| state | Settings shows | Home card |
|---|---|---|
| goal null | Off selected | hidden (as today) |
| goal leanout | Lean-out selected | unchanged lean-out card |
| goal cut, on | Cut selected, "On now" | "Cut", runs N of 3, intake block |
| goal cut, starts later | Cut, "Starts <date>" | shown as pending, like lean-out pending |
| intake not trustworthy | - | "Log every meal…" line, no numbers |

## Done when

- Web vitest tests for the card's cut branch (title, runs line, both intake
  branches) and the settings 3-way save payload.
- API test for `runsThisWeek` in `/leanout-status`.
- Build, API tests, web tests, lint, svelte-check pass.
- Move this file to `Specs/done/`.
