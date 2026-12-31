import { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { db } from '../db.js';
import { GOAL_MODES, KG_TO_LBS, weeklyWeightRateLbs, type GoalMode } from 'fitlocal-shared';
import { localDate, addDays, mondayOf, daysBetween } from '../lib/session-window.js';
import { isCalendarDate } from '../lib/dates.js';
import { getTrainingMode } from '../lib/training-mode.js';

const DAY_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';

// Runtime validation (#82) — see routes/sets.ts for the conventions.
const updateGoalsBody = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    maintenanceCalories: { type: ['number', 'null'], minimum: 0 },
    targetCalories: { type: ['number', 'null'], minimum: 1 },
    targetProteinG: { type: ['number', 'null'], minimum: 0 },
    targetWeightKg: { type: ['number', 'null'], exclusiveMinimum: 0 },
    cutStartDate: { type: ['string', 'null'], pattern: DAY_PATTERN },
    cutEndDate: { type: ['string', 'null'], pattern: DAY_PATTERN },
    maxHr: { type: ['number', 'null'], minimum: 0 },
    goalMode: { type: ['string', 'null'], enum: [...GOAL_MODES, null] },
    goalModeStartDate: { type: ['string', 'null'], pattern: DAY_PATTERN },
  },
} as const;

// A 0 (or less) stored in target_calories / target_weight_kg predates the
// refusal of 0 on write. It means "not set"; the row itself is left alone.
function setTarget(n: number | null | undefined): number | null {
  return n != null && n > 0 ? n : null;
}

function goalsResponse(g: any) {
  return {
    maintenanceCalories: g.maintenance_calories,
    targetCalories: setTarget(g.target_calories),
    targetProteinG: g.target_protein_g,
    targetWeightKg: setTarget(g.target_weight_kg),
    cutStartDate: g.cut_start_date,
    cutEndDate: g.cut_end_date,
    maxHr: g.max_hr,
    goalMode: g.goal_mode ?? null,
    goalModeStartDate: g.goal_mode_start_date ?? null,
  };
}

export async function goalRoutes(app: FastifyInstance) {
  // GET /goals — returns current goals or empty defaults
  app.get('/goals', async () => {
    const row = db.all(sql`SELECT * FROM user_goals LIMIT 1`) as any[];
    if (row.length === 0) {
      return {
        maintenanceCalories: null,
        targetCalories: null,
        targetProteinG: null,
        targetWeightKg: null,
        cutStartDate: null,
        cutEndDate: null,
        maxHr: null,
        goalMode: null,
        goalModeStartDate: null,
      };
    }
    return goalsResponse(row[0]);
  });

  // GET /goals/training-mode — the mode the generator uses today, and why a
  // set lean-out mode isn't on yet (start date ahead, or re-entry still running).
  app.get('/goals/training-mode', async () => getTrainingMode(db, localDate()));

  // PUT /goals — upsert the single goals row
  app.put<{
    Body: {
      maintenanceCalories?: number | null;
      targetCalories?: number | null;
      targetProteinG?: number | null;
      targetWeightKg?: number | null;
      cutStartDate?: string | null;
      cutEndDate?: string | null;
      maxHr?: number | null;
      goalMode?: GoalMode | null;
      goalModeStartDate?: string | null;
    };
  }>('/goals', { schema: { body: updateGoalsBody } }, async (req, reply) => {
    const body = req.body;
    const { maintenanceCalories, targetCalories, targetProteinG, targetWeightKg, cutStartDate, cutEndDate, maxHr, goalMode, goalModeStartDate } = body;

    // The schema pattern only checks the shape; "2026-02-31" needs a real calendar check.
    // Done before any write so a bad date never half-saves the other fields.
    const dateFields = { cutStartDate, cutEndDate, goalModeStartDate };
    const badDates = Object.entries(dateFields)
      .filter(([, v]) => v != null && !isCalendarDate(v))
      .map(([k]) => `${k} must be a real calendar date (YYYY-MM-DD)`);
    if (badDates.length > 0) {
      return reply.code(400).send({ error: 'Validation failed', details: badDates });
    }

    // Omitted key = leave the column alone; explicit null = clear it.
    const has = (k: keyof typeof body) => body[k] !== undefined;

    const existing = db.all(sql`SELECT id FROM user_goals LIMIT 1`) as any[];

    if (existing.length === 0) {
      db.run(sql`
        INSERT INTO user_goals (maintenance_calories, target_calories, target_protein_g, target_weight_kg, cut_start_date, cut_end_date, max_hr, goal_mode, goal_mode_start_date, updated_at)
        VALUES (${maintenanceCalories ?? null}, ${targetCalories ?? null}, ${targetProteinG ?? null}, ${targetWeightKg ?? null}, ${cutStartDate ?? null}, ${cutEndDate ?? null}, ${maxHr ?? null}, ${goalMode ?? null}, ${goalModeStartDate ?? null}, datetime('now'))
      `);
    } else {
      db.run(sql`
        UPDATE user_goals SET
          maintenance_calories = CASE WHEN ${has('maintenanceCalories') ? 1 : 0} THEN ${maintenanceCalories ?? null} ELSE maintenance_calories END,
          target_calories = CASE WHEN ${has('targetCalories') ? 1 : 0} THEN ${targetCalories ?? null} ELSE target_calories END,
          target_protein_g = CASE WHEN ${has('targetProteinG') ? 1 : 0} THEN ${targetProteinG ?? null} ELSE target_protein_g END,
          target_weight_kg = CASE WHEN ${has('targetWeightKg') ? 1 : 0} THEN ${targetWeightKg ?? null} ELSE target_weight_kg END,
          cut_start_date = CASE WHEN ${has('cutStartDate') ? 1 : 0} THEN ${cutStartDate ?? null} ELSE cut_start_date END,
          cut_end_date = CASE WHEN ${has('cutEndDate') ? 1 : 0} THEN ${cutEndDate ?? null} ELSE cut_end_date END,
          max_hr = CASE WHEN ${has('maxHr') ? 1 : 0} THEN ${maxHr ?? null} ELSE max_hr END,
          goal_mode = CASE WHEN ${has('goalMode') ? 1 : 0} THEN ${goalMode ?? null} ELSE goal_mode END,
          goal_mode_start_date = CASE WHEN ${has('goalModeStartDate') ? 1 : 0} THEN ${goalModeStartDate ?? null} ELSE goal_mode_start_date END,
          updated_at = datetime('now')
        WHERE id = ${existing[0].id}
      `);
    }

    // Return the saved goals
    const saved = db.all(sql`SELECT * FROM user_goals LIMIT 1`) as any[];
    return goalsResponse(saved[0]);
  });

  // GET /goals/daily-nutrition — today's intake vs targets
  app.get('/goals/daily-nutrition', async () => {
    const goals = db.all(sql`SELECT * FROM user_goals LIMIT 1`) as any[];
    if (goals.length === 0) return { isInCut: false };

    const g = goals[0];
    const today = localDate();

    const isInCut = g.cut_start_date && g.cut_end_date &&
      today >= g.cut_start_date && today <= g.cut_end_date;

    let snapshot = db.all<{ date: string; calories: number | null; protein_g: number | null }>(
      sql`SELECT date, calories, protein_g FROM health_snapshots WHERE date = ${today} LIMIT 1`
    );

    // Fall back to most recent snapshot if today's hasn't synced yet
    let snapshotDate = today;
    let isStale = false;
    if (snapshot.length === 0 || (snapshot[0].calories == null && snapshot[0].protein_g == null)) {
      const fallback = db.all<{ date: string; calories: number | null; protein_g: number | null }>(
        sql`SELECT date, calories, protein_g FROM health_snapshots
            WHERE calories IS NOT NULL AND calories > 0
            ORDER BY date DESC LIMIT 1`
      );
      if (fallback.length > 0) {
        snapshot = fallback;
        snapshotDate = fallback[0].date;
        isStale = true;
      }
    }

    const maintenance = g.maintenance_calories || 2200;
    const currentCalories = snapshot.length > 0 && snapshot[0].calories
      ? Math.round(snapshot[0].calories)
      : null;
    const currentProtein = snapshot.length > 0 ? snapshot[0].protein_g : null;

    const deficitMagnitude = currentCalories != null && currentCalories > 0
      ? Math.round(maintenance - currentCalories)
      : null;
    const deficitPct = deficitMagnitude != null
      ? Math.round((deficitMagnitude / maintenance) * 100) / 100
      : null;

    return {
      date: today,
      snapshotDate,
      isStale,
      calories: {
        current: currentCalories,
        target: setTarget(g.target_calories),
      },
      protein: {
        current: currentProtein != null ? Math.round(currentProtein) : null,
        target: g.target_protein_g,
      },
      isInCut: !!isInCut,
      deficitMagnitude,
      deficitPct,
    };
  });

  // GET /goals/weight-trend — weight data with 7-day moving average and rate
  app.get<{ Querystring: { since?: string } }>('/goals/weight-trend', async (req) => {
    const goals = db.all(sql`SELECT * FROM user_goals LIMIT 1`) as any[];
    const g = goals.length > 0 ? goals[0] : null;

    // Default to 90 days of data
    const since = req.query.since || addDays(localDate(), -90);

    // Fetch extra 7 days before 'since' to seed the moving average
    const seedDate = addDays(since.slice(0, 10), -7);

    const rows = db.all<{ date: string; body_weight_kg: number }>(sql`
      SELECT date, body_weight_kg
      FROM health_snapshots
      WHERE body_weight_kg IS NOT NULL AND body_weight_kg > 0
        AND date >= ${seedDate}
      ORDER BY date ASC
    `);

    if (rows.length === 0) {
      return { points: [], weeklyRateLbs: null, targetWeightKg: setTarget(g?.target_weight_kg), cutStartDate: g?.cut_start_date, cutEndDate: g?.cut_end_date };
    }

    // Build a map of date -> weight for fast lookups
    const weightByDate = new Map<string, number>();
    for (const r of rows) {
      weightByDate.set(r.date, r.body_weight_kg);
    }

    // Compute 7-day moving average for each point
    const points: { date: string; rawKg: number; trendKg: number }[] = [];

    for (const r of rows) {
      if (r.date < since) continue; // skip seed data from output

      // Collect weights from the 7 days ending on this date
      const windowWeights: number[] = [];
      for (let d = 0; d < 7; d++) {
        const checkDate = addDays(r.date, -d);
        const w = weightByDate.get(checkDate);
        if (w != null) windowWeights.push(w);
      }

      const trendKg = windowWeights.length > 0
        ? Math.round((windowWeights.reduce((a, b) => a + b, 0) / windowWeights.length) * 10) / 10
        : r.body_weight_kg;

      points.push({ date: r.date, rawKg: r.body_weight_kg, trendKg });
    }

    // Weekly rate: latest 7-day avg vs. the point nearest 7 days back (local
    // date); null when the data is too sparse for a meaningful weekly rate.
    const weeklyRateLbs = weeklyWeightRateLbs(points, localDate());

    return {
      points,
      weeklyRateLbs,
      targetWeightKg: setTarget(g?.target_weight_kg),
      cutStartDate: g?.cut_start_date ?? null,
      cutEndDate: g?.cut_end_date ?? null,
    };
  });

  // GET /goals/weekly-progress — weekly cut progress summary
  app.get('/goals/weekly-progress', async () => {
    const goals = db.all(sql`SELECT * FROM user_goals LIMIT 1`) as any[];
    if (goals.length === 0) return { isInCut: false };

    const g = goals[0];
    const todayStr = localDate();

    const isInCut = g.cut_start_date && g.cut_end_date &&
      todayStr >= g.cut_start_date && todayStr <= g.cut_end_date;
    if (!isInCut) return { isInCut: false };

    // Monday of current week
    const mondayStr = mondayOf(todayStr);

    const maintenance = g.maintenance_calories || 2200;
    const targetCalories = g.target_calories || maintenance;
    const targetDeficit = maintenance - targetCalories;

    // This week's nutrition data
    const calRows = db.all<{ calories: number; protein_g: number | null }>(sql`
      SELECT calories, protein_g FROM health_snapshots
      WHERE date >= ${mondayStr} AND date <= ${todayStr}
        AND calories IS NOT NULL AND calories > 0
    `);

    const daysLogged = calRows.length;
    const avgCalories = daysLogged > 0
      ? Math.round(calRows.reduce((s, r) => s + r.calories, 0) / daysLogged)
      : null;
    const avgDeficit = avgCalories != null ? maintenance - avgCalories : null;

    // Weight trend: compare current 7-day avg to 7 days ago
    const weightRows = db.all<{ date: string; body_weight_kg: number }>(sql`
      SELECT date, body_weight_kg FROM health_snapshots
      WHERE body_weight_kg IS NOT NULL AND body_weight_kg > 0
        AND date >= date(${todayStr}, '-14 days')
      ORDER BY date ASC
    `);

    const weightByDate = new Map<string, number>();
    for (const r of weightRows) weightByDate.set(r.date, r.body_weight_kg);

    function trendAvg(refDate: string): number | null {
      const weights: number[] = [];
      for (let d = 0; d < 7; d++) {
        const checkDate = addDays(refDate, -d);
        const w = weightByDate.get(checkDate);
        if (w != null) weights.push(w);
      }
      return weights.length >= 2 ? weights.reduce((a, b) => a + b, 0) / weights.length : null;
    }

    const currentTrendKg = trendAvg(todayStr);
    const weekAgoTrendKg = trendAvg(addDays(todayStr, -7));

    let changeLbs: number | null = null;
    if (currentTrendKg != null && weekAgoTrendKg != null) {
      changeLbs = Math.round((currentTrendKg - weekAgoTrendKg) * KG_TO_LBS * 10) / 10;
    }

    // Target pace: lbs/week needed to reach goal by end date
    let weeklyTargetLbs: number | null = null;
    if (g.target_weight_kg && g.cut_end_date && currentTrendKg) {
      const weeksRemaining = Math.max(1,
        daysBetween(todayStr, g.cut_end_date.slice(0, 10)) / 7
      );
      weeklyTargetLbs = Math.round((g.target_weight_kg - currentTrendKg) * KG_TO_LBS / weeksRemaining * 10) / 10;
    }

    // Pace classification
    let pace: string | null = null;
    if (changeLbs != null && daysLogged >= 3) {
      if (changeLbs < -2.0) {
        pace = 'ahead'; // losing too fast
      } else if (changeLbs <= 0 && avgDeficit != null && avgDeficit >= targetDeficit * 0.8) {
        pace = 'on_track';
      } else if (changeLbs > 0) {
        pace = 'behind';
      } else if (avgDeficit != null && avgDeficit >= targetDeficit * 0.5) {
        pace = 'on_track';
      } else {
        pace = 'behind';
      }
    }

    return {
      isInCut: true,
      week: {
        avgCalories,
        avgDeficit,
        targetDeficit,
        daysLogged,
      },
      weight: {
        currentTrendLbs: currentTrendKg != null ? Math.round(currentTrendKg * KG_TO_LBS * 10) / 10 : null,
        changeLbs,
        weeklyTargetLbs,
      },
      pace,
    };
  });
}
