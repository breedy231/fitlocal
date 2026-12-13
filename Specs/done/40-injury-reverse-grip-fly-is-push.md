# 40: Injury filter treats reverse-grip flies as push

## Goal

`packages/api/src/lib/injury.ts:29`:
`const NOT_PUSH = /rear|reverse|back.?fly/i;` The bare `reverse` also matches
"Reverse Grip Dumbbell Fly", which is a chest exercise. So with a
`freeweight_push` restriction active, the exercise is wrongly kept
(`isFreeWeightPush` returns false). Spec 31 fixed the same word in
`packages/api/src/lib/recovery.ts:14` with `reverse(?![\s-]+grip)`.

Same applies to "Reverse Grip Bench Press": `PUSH_MOVE` matches `bench`, then
`NOT_PUSH` matches `reverse` and excuses it. That one is push too.

## Scope

In:
- Change `NOT_PUSH` to `/rear|reverse(?![\s-]+grip)|back.?fly/i`.
- Tests in `packages/api/src/lib/injury.test.ts` (it has a `removed(name,
  equipment)` helper and the `PT_RULES` restriction, which has
  `freeweight_push`):
  - removed: "Reverse Grip Dumbbell Fly" (dumbbell), "Reverse-Grip Barbell
    Bench Press" (barbell), "Reverse Grip Bench Press" (barbell);
  - still kept (not push): "Dumbbell Bent Over Reverse Fly" (already in the
    file), "Reverse Pec Deck" (machine), "Rear Delt Fly" (dumbbell),
    "Reverse Cable Crossover" (cable);
  - and one case with a hyphen: "Reverse-Grip Dumbbell Fly".
- Delete the NIGHT_TODOS.md line that starts
  `- packages/api/src/lib/injury.ts:29`.

Out: `OVERHEAD`, `PUSH_MOVE`, the recovery regexes, any other pattern.

## Done when

New cases fail before the change (the first three) and pass after; all API
tests, build and lint pass.
