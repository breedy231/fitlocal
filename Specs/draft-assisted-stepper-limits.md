# Draft: Limits for the assisted-weight minus button

**Status: draft (not ready).** Needs answers from Brendan. Raised in the spec 77
night report; two of the three points need a look at real data, which the night
agent cannot do.

## The question

Since spec 77 the weight minus button on an assisted exercise (assisted pull-up
or dip machine) goes below 0, down to negative lbs (the counterweight). Three
loose ends:

1. Holding the minus button repeats a large step every fraction of a second
   with no floor. Should there be one (for example -200 lb)?
2. The stepper matches on the word "assisted" in the exercise name, so a
   stretch such as "Assisted Chest Stretch" also gets the negative stepper.
   Should mobility exercises be excluded?
3. Some older assisted sets might have been stored as a POSITIVE counterweight
   (the code in `lib/progression.ts` still has a branch for that). Stepping
   such a set through 0 would flip its meaning. Is that the case in your data?
   (Only you can check; the query is in the spec 77 report.)

## Options

- 1: floor at -200 lb / floor at -100 lb / no floor.
- 2: exclude mobility names from the stepper / leave as is.
- 3: if positive rows exist, a one-time cleanup that flips them; if none, nothing.

## Recommendation

1: floor at -200 lb, nobody uses more. 2: exclude mobility names, it is a
one-line check using the existing mobility pattern. 3: run the query first; do
nothing unless it returns rows. Nothing is decided until you answer.
