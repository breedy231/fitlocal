# Draft: Limits for the assisted-weight minus button

**Status: draft (not ready).** Needs an answer from Brendan.

## The question for Brendan

When you log an assisted pull-up or dip, what is the number you enter (for
example the counterweight, where more means easier)?

Assisted sets already stored are positive numbers, not negative ones. Until the
meaning is known, no spec may change the sign of stored weights or convert them,
and the changes below wait, because a floor and a "step through 0" rule depend on
the answer.

## Background

Since spec 77 the weight minus button on an assisted exercise goes below 0.

1. Holding the button repeats a large step with no floor.
2. The stepper matches the word "assisted" in the name, so a stretch such as
   "Assisted Chest Stretch" also gets it.
3. Stepping a positive set down through 0 may flip its meaning
   (`lib/progression.ts` still has a branch for positive counterweights).

## Leaning, to confirm once the question is answered

1: floor at -200 lb. 2: exclude mobility names, using the existing mobility
pattern. 3: depends on the answer; no stored row changes without a separate,
explicit decision.
