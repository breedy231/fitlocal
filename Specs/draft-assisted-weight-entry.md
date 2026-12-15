# Draft: how do you enter an assisted weight on the live log page?

QUESTION FOR BRENDAN: on the live log page (`lib/workout/SetRow.svelte`) the
weight box is `type="number"` with `inputmode="decimal"`, and the minus button
stops at 0. On an iPhone the decimal keypad has no minus key (believed, check on
the phone), so a negative weight (-14 kg = 14 kg of help) cannot be typed there
for a new assisted lift. Once a lift already has a negative weight (from history
or a suggestion), spec 61 lets the minus button keep going. Which of these do you
want for the first entry?
1. A per-set or per-exercise "assisted" switch that flips the sign of the weight
   you type (you always type a positive number of lbs of help).
2. The minus button below 0 only for exercises whose name says assisted
   (Assisted Pull-Up, Assisted Dip), so tapping it from 0 gives -5 lb.
3. Drop `inputmode="decimal"` on that box so the full keyboard (with a minus key)
   shows.

Need from the answer: which option, and whether it applies to the history edit
and back-log pages too (their weight boxes are plain `type="number"`).

Checked 2026-12-15: `SetRow.svelte` has `inputmode="decimal"` on the weight
input; `stepWeightKg` in `lib/workout/weight-units.ts` floors at 0.
