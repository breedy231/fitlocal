# 84: Generate page stops sending a deleted gym profile

No dependencies. Edits `packages/web/src/routes/generate/+page.svelte` and adds one
small lib file. Spec 81 edits `routes/generate.ts` on the API side; no shared file.

## Goal

The generate page remembers the chosen gym profile id in localStorage
(`fitlocal-profile-id`, read at about line 81). If that profile is later deleted
in Settings, `selectedProfileId` still holds the dead id. The page then shows the
first profile as selected (`selectedProfile` falls back to `profiles[0]`, line
~86, and no pill is highlighted), but every request still sends
`profileId=<dead id>`. The API's `resolveEquipment` (`routes/generate.ts`, line
~16) finds no such profile and silently applies NO equipment restriction. So the
screen says "Travel gym" and the workout is built from the full gym.

`onMount` (line ~97-100) only fixes the case where the stored id is 0.

## Scope

1. New `packages/web/src/lib/equipment-profile.ts`, pure:
   `export function pickProfileId(profiles: { id: number }[], storedId: number): number`.
   Returns `storedId` when a profile with that id exists; otherwise the first
   profile's id; `0` when the list is empty (keep the stored id out of it:
   return 0, not the dead id).
2. In the page's `onMount`, after `profiles` loads, set
   `selectedProfileId = pickProfileId(profiles, selectedProfileId)` (replacing
   the `!selectedProfileId` check) and, if the value changed, write the new id to
   `localStorage` under `fitlocal-profile-id` the same way `selectProfile` does.
   Keep the empty `catch` for the "profiles not available yet" case.
3. No other behaviour changes. Do not touch the API.

Tests, new `packages/web/src/lib/equipment-profile.test.ts`:
- stored id present: returned unchanged.
- stored id not in the list: first profile's id (fails before: no such function;
  the point of the spec is the page now uses it).
- stored `0` with profiles: first profile's id.
- empty list: `0`.

Out of scope: making the API reject an unknown `profileId` (a possible later
spec), any redesign of the pills.

When done, remove the `NIGHT_TODOS.md` line that begins
`packages/web/src/routes/generate/+page.svelte:81 selectedProfileId`.

## Done when

Tests, build, lint, `svelte-check` pass. The page logic is only verifiable by
reading; say so in the commit message if you did not load it.
