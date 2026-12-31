import { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { db } from '../db.js';
import { computeAllMuscleRecoveries } from '../lib/recovery.js';
import { getTrainingMode } from '../lib/training-mode.js';
import { localDate, addDays, mondayOf, mondayOfSql } from '../lib/session-window.js';
import { PERFORMED_SET, PERFORMED_WORKOUT } from '../lib/performed-sets.js';
import { SET_VOLUME } from '../lib/volume.js';

// Monday of each workout's Mon-Sun week: the bucket for weekly rollups.
const WEEK_START_SQL = sql.raw(mondayOfSql('w.date'));

const MUSCLE_GROUPS = [
  'chest', 'shoulders', 'triceps', 'back', 'biceps',
  'quads', 'hamstrings', 'glutes', 'calves', 'core',
];

export async function recoveryRoutes(app: FastifyInstance) {
  app.get('/recovery-summary', async () => {
    const recoveries = computeAllMuscleRecoveries(db);
    const muscles = MUSCLE_GROUPS.map(name => ({
      name,
      recoveryPct: Math.round((recoveries.get(name) ?? 1) * 100),
    }));
    return { muscles };
  });

  // Weekly goals: current week stats vs 4-week average targets
  app.get('/weekly-goals', async () => {
    // Current week (Mon-Sun)
    const mondayStr = mondayOf(localDate());

    // 4 weeks back for baseline
    const fourWeeksStr = addDays(mondayStr, -28);

    // Weekly stats for last 4 weeks + current
    const weekRows = db.all<{ week_start: string; days_trained: number; working_sets: number }>(sql`
      SELECT CASE WHEN strftime('%w', w.date) = '1' THEN w.date
                  ELSE date(w.date, 'weekday 1', '-7 days') END as week_start,
        COUNT(DISTINCT w.date) as days_trained,
        COUNT(s.id) as working_sets
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      LEFT JOIN sets s ON s.workout_exercise_id = we.id AND s.is_warmup = 0 AND s.reps > 0 AND ${PERFORMED_SET()}
      WHERE w.date >= ${fourWeeksStr}
        AND ${PERFORMED_WORKOUT()}
      GROUP BY week_start
      ORDER BY week_start
    `);

    // Current week stats
    const currentWeek = weekRows.find(r => r.week_start >= mondayStr);
    const priorWeeks = weekRows.filter(r => r.week_start < mondayStr);

    const avgDays = priorWeeks.length > 0
      ? Math.round(priorWeeks.reduce((s, w) => s + w.days_trained, 0) / priorWeeks.length)
      : 4;
    const avgSets = priorWeeks.length > 0
      ? Math.round(priorWeeks.reduce((s, w) => s + w.working_sets, 0) / priorWeeks.length)
      : 60;

    // Recovery average
    const recoveries = computeAllMuscleRecoveries(db);
    let recoverySum = 0;
    let recoveryCount = 0;
    for (const pct of recoveries.values()) {
      recoverySum += pct;
      recoveryCount++;
    }
    const recoveryAvg = recoveryCount > 0 ? Math.round((recoverySum / recoveryCount) * 100) : 100;

    return {
      volume: { current: currentWeek?.working_sets ?? 0, target: Math.max(avgSets, 1) },
      consistency: { current: currentWeek?.days_trained ?? 0, target: Math.max(avgDays, 1) },
      recovery: { current: recoveryAvg, target: 100 },
    };
  });

  // Training load: 28-day EWMA of daily workout volume
  app.get('/training-load', async () => {
    // Get daily volume for the last 56 days (28 for current EWMA, 28 more for baseline)
    // Assisted (negative) sets are left out on purpose: see Specs/59.
    const rows = db.all<{ workout_date: string; volume: number; effort: number | null }>(sql`
      SELECT w.date as workout_date,
        SUM(s.reps * s.weight_kg * COALESCE(s.multiplier, 1.0)) as volume,
        w.effort_rating as effort
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN sets s ON s.workout_exercise_id = we.id
      WHERE w.date >= date(${localDate()}, '-56 days')
        AND s.is_warmup = 0
        AND s.reps > 0
        AND s.weight_kg > 0
        AND ${PERFORMED_SET()}
      GROUP BY w.id
      ORDER BY w.date ASC
    `);

    // Build daily volume map (sum if multiple workouts per day)
    const dailyVolume = new Map<string, number>();
    for (const r of rows) {
      // Scale volume by effort rating if available (normalize around 5)
      const effortFactor = r.effort ? r.effort / 5 : 1.0;
      const adjusted = r.volume * effortFactor;
      dailyVolume.set(r.workout_date, (dailyVolume.get(r.workout_date) ?? 0) + adjusted);
    }

    // Compute EWMA over 28-day windows
    const today = localDate();
    const alpha = 2 / (7 + 1); // ~7-day smoothing factor

    function computeEWMA(endDate: string, days: number): number {
      let ewma = 0;
      for (let d = days - 1; d >= 0; d--) {
        const dateStr = addDays(endDate, -d);
        const vol = dailyVolume.get(dateStr) ?? 0;
        ewma = alpha * vol + (1 - alpha) * ewma;
      }
      return ewma;
    }

    const currentLoad = computeEWMA(today, 28);

    // Baseline: EWMA ending 28 days ago (the prior 28-day window)
    const baselineEnd = addDays(today, -28);
    const baselineLoad = computeEWMA(baselineEnd, 28);

    // Ratio of current to baseline
    let ratio = 1.0;
    let label: 'well_below' | 'below' | 'steady' | 'above' | 'well_above' = 'steady';

    if (baselineLoad > 0) {
      ratio = currentLoad / baselineLoad;
      if (ratio < 0.7) label = 'well_below';
      else if (ratio < 0.9) label = 'below';
      else if (ratio <= 1.1) label = 'steady';
      else if (ratio <= 1.3) label = 'above';
      else label = 'well_above';
    } else if (currentLoad > 0) {
      label = 'above'; // training after a break
    }

    return {
      label,
      ratio: Math.round(ratio * 100) / 100,
      currentLoad: Math.round(currentLoad),
      baselineLoad: Math.round(baselineLoad),
    };
  });

  // Deload suggestion — analyze weekly volume trend (lower threshold during cuts).
  // Only finished Mon-Sun weeks (Central) are used. The current week is left out:
  // it is only partly done, so early in the week its small volume would read as a
  // drop and reset the count, and late in the week the count could jump. This way
  // the current week can no longer change the answer. Weeks after it are left out
  // too: a workout with a mistyped future date would otherwise become the "last
  // week", and the gap before it would be filled with zero weeks and reset the
  // count. The query window starts on a Monday (8 full weeks before the current
  // one), so the oldest week is never a partial week that shrinks day by day.
  app.get('/deload-check', async () => {
    const today = localDate();
    const currentWeek = mondayOf(today);
    const allRows = db.all(sql`
      SELECT
        ${WEEK_START_SQL} as week,
        SUM(CASE WHEN s.is_warmup = 0 THEN ${SET_VOLUME()} ELSE 0 END) as weeklyVolume
      FROM workouts w
      JOIN workout_exercises we ON we.workout_id = w.id
      JOIN sets s ON s.workout_exercise_id = we.id
      WHERE w.date >= date(${currentWeek}, '-56 days')
        AND ${PERFORMED_SET()}
      GROUP BY ${WEEK_START_SQL}
      ORDER BY week ASC
    `) as { week: string; weeklyVolume: number }[];
    const rows = allRows.filter(r => r.week < currentWeek);

    if (rows.length < 3) {
      return { suggest: false, reason: 'Not enough data (need 3+ weeks)', consecutiveWeeks: 0 };
    }

    // In a deficit (cut or lean-out), fatigue builds faster. Lean-out takes its
    // volume trims from this signal instead of from daily calories (#132).
    const mode = getTrainingMode(db, today).mode;
    const isInCut = mode === 'cut' || mode === 'leanout';

    // The query only returns weeks that have sets. Fill the gaps with 0 so a
    // week off sits between its neighbours instead of being stepped over. The
    // fill stops at the last finished week with data.
    const volumeByWeek = new Map(rows.map(r => [r.week, r.weeklyVolume]));
    const lastWeek = rows[rows.length - 1].week;
    const weeks: { week: string; volume: number; trained: boolean }[] = [];
    for (let week = rows[0].week; week <= lastWeek; ) {
      weeks.push({ week, volume: volumeByWeek.get(week) ?? 0, trained: volumeByWeek.has(week) });
      const next = addDays(week, 7);
      if (next <= week) break; // addDays returns a malformed date unchanged
      week = next;
    }

    // Count consecutive weeks of increasing volume. A week off resets the count,
    // and the week after it is not a rise: there is nothing for it to beat.
    // "Off" means no performed sets at all; a week of only assisted sets (volume 0)
    // is still a trained week.
    let consecutive = 0;
    for (let i = weeks.length - 1; i > 0; i--) {
      if (weeks[i - 1].trained && weeks[i].volume > weeks[i - 1].volume) {
        consecutive++;
      } else {
        break;
      }
    }

    // During a cut, fatigue accumulates faster — trigger deload after 3 weeks instead of 4
    const threshold = isInCut ? 3 : 4;
    const suggest = consecutive >= threshold;
    return {
      suggest,
      consecutiveWeeks: consecutive,
      isInCut: !!isInCut,
      message: suggest
        ? isInCut
          ? `You've increased volume for ${consecutive} straight weeks in a calorie deficit. Recovery is reduced in a deficit — consider a deload week (reduce volume 40%).`
          : `You've increased volume for ${consecutive} straight weeks. Consider reducing volume 40% this week.`
        : null,
      weeklyVolumes: weeks.map(w => ({ week: w.week, volume: Math.round(w.volume) })),
    };
  });
}
