# Draft: how long ago is an exercise you have never done?

QUESTION FOR BRENDAN: `lib/generator.ts:236` scores a never-done exercise as
if it were last done 7 days ago, while the swap-alternatives code in
`routes/generate.ts` treats it as 999 days. So a never-done exercise ranks
low when the generator builds a workout and high when you swap one. Which
one do you want?

1. Never-done counts as 7 days ago everywhere (new moves are not pushed).
2. Never-done counts as long ago everywhere (new moves float to the top).
3. Keep them different on purpose; add a comment saying why.

Option 2 changes which exercises the generator picks tonight, so it needs
your call. Once decided this is a one-constant spec with a test in
`generator.test.ts` and `generate.replace.test.ts`.
