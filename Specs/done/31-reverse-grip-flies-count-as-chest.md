# 31: Reverse-grip flies count as chest again

## Goal

Spec 20's chest guard in `MUSCLE_KEYWORDS.chest`
(`packages/api/src/lib/recovery.ts`) skips names with `reverse` before
fly/pec/crossover, so rear-delt moves don't count as chest. It also drops
reverse-GRIP moves ('Reverse Grip Dumbbell Fly', 'Reverse Grip Pec Deck',
'Reverse Grip Cable Crossover'), which ARE chest. The `it.fails` rows in
`recovery.test.ts` pin this.

## Scope

In:
- Narrow `reverse` in the chest guard to `reverse(?![\s-]grip)`.
- Turn the `it.fails.each` rows in `recovery.test.ts` into normal `it.each`
  rows expecting `['chest']`.
- Check the `shoulders` pattern does not now also claim them (`reverse.?fly`
  matches "Reverse Grip Dumbbell Fly"? It shouldn't: "reverse grip dumbbell
  fly" has words between). Add rows asserting the reverse-grip names are
  chest only, and that 'Reverse Fly', 'Reverse Pec Deck', 'Rear Delt Fly'
  stay shoulders, not chest.
- Delete the NIGHT_TODOS.md line that starts
  `- packages/api/src/lib/recovery.ts:13`.

Out: every other muscle pattern.

## Done when

The new rows pass; they fail before the change. Full API suite green.
