# Draft: how should an assisted lift (negative weight) behave?

QUESTION FOR BRENDAN: spec 44 left negative `weight_kg` valid so an
assisted pull-up or dip can be logged as a negative number (-14 kg = 14 kg of
help). Do you want assisted lifts to be first-class everywhere (the list below),
or is "stored as a negative, ignored by reports and progression" enough? If
first-class, confirm the rules: (1) volume = reps x weight stays as is, or
assisted sets count 0 volume; (2) less assistance (-9 after -14) is progress and
a PR; (3) a deload adds assistance back.

Open places (from NIGHT_TODOS.md, all checked 2026-12-15 by search, none fixed):
- `lib/backlog.ts` back-log body has `weightKg: minimum: 0`, so an assisted lift
  cannot be back-logged.
- Volume sums `reps * weight_kg` and so goes down or below zero: `/reports/volume`,
  exercise-progression `sessionVolume`, `/reports/summary` `totalVolumeKg`,
  `/deload-check` (reads less assistance as "increasing volume"), challenges,
  achievements.
- Ignored because they keep only `weight_kg > 0`: `/reports/personal-records`,
  `prWeightKg` in `routes/workouts.ts`, `recentWeightIncreaseIds`,
  `/reports/exercise-1rm-history`, `/training-load`, `epley1RM` returns 0.
- `lib/progression.ts`: a deload of a negative weight returns 0, a bodyweight
  "up" resets to 0, the layoff drop skips weights <= 0.

Once decided, split into small specs per area (reports, progression, PRs).
