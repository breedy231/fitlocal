import { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { db, schema } from '../db.js';
import { parseHealthExportZip, computeLatestByMetric, computeMissingMetrics } from '../lib/health-xml-parser.js';
import { lbsToKg, inchesToCm, normalizeBodyFatPct } from 'fitlocal-shared';
import { localDate, addDays, isCalendarDate } from '../lib/dates.js';
import { parseAutoExport, type AutoExportPayload } from '../lib/health-auto-export.js';

// Runtime validation (#82) — see routes/sets.ts for the conventions.
// steps is number (not integer): HealthKit sends float aggregates.

// A day is YYYY-MM-DD; every reader compares it as text. The pattern also
// rejects null (AJV would coerce it to ""). Handlers add isCalendarDate() to
// refuse days that do not exist, such as 2026-02-31.
const dayString = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;
const BAD_DATE = { error: 'Validation failed', details: ['date must be a real calendar date (YYYY-MM-DD)'] };

const healthSnapshotBody = {
  type: 'object',
  additionalProperties: false,
  required: ['date'],
  properties: {
    date: dayString,
    restingHr: { type: ['number', 'null'] },
    hrv: { type: ['number', 'null'] },
    sleepHours: { type: ['number', 'null'] },
    calories: { type: ['number', 'null'] },
    proteinG: { type: ['number', 'null'] },
    steps: { type: ['number', 'null'] },
    bodyWeightKg: { type: ['number', 'null'] },
    bodyFatPct: { type: ['number', 'null'] },
    leanMassKg: { type: ['number', 'null'] },
    waistCm: { type: ['number', 'null'] },
  },
} as const;

// `date` / `dayOffset` pick which day the values belong to (default: today).
// The Shortcut re-sends yesterday (`dayOffset: -1`) so a day that synced before
// the last meal was logged gets its final totals.
const SYNC_MAX_DAYS_BACK = 14;
const healthSyncBody = {
  type: 'object',
  additionalProperties: false,
  properties: {
    date: dayString,
    dayOffset: { type: 'integer', minimum: -SYNC_MAX_DAYS_BACK, maximum: 0 },
    hrv: { type: ['number', 'null'] },
    restingHr: { type: ['number', 'null'] },
    sleepHours: { type: ['number', 'null'] },
    steps: { type: ['number', 'null'] },
    bodyWeightKg: { type: ['number', 'null'] },
    bodyWeightLbs: { type: ['number', 'null'] },
    calories: { type: ['number', 'null'] },
    proteinG: { type: ['number', 'null'] },
    bodyFatPct: { type: ['number', 'null'] },
    leanMassKg: { type: ['number', 'null'] },
    leanMassLbs: { type: ['number', 'null'] },
    waistCm: { type: ['number', 'null'] },
    waistIn: { type: ['number', 'null'] },
  },
} as const;

const syncBatchBody = {
  type: 'object',
  additionalProperties: false,
  required: ['snapshots'],
  properties: {
    snapshots: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['date'],
        properties: {
          date: dayString,
          hrv: { type: ['number', 'null'] },
          restingHr: { type: ['number', 'null'] },
          sleepHours: { type: ['number', 'null'] },
          steps: { type: ['number', 'null'] },
          bodyWeightKg: { type: ['number', 'null'] },
          calories: { type: ['number', 'null'] },
          proteinG: { type: ['number', 'null'] },
          bodyFatPct: { type: ['number', 'null'] },
          leanMassKg: { type: ['number', 'null'] },
          waistCm: { type: ['number', 'null'] },
        },
      },
    },
  },
} as const;

const importSamplesBody = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'samples'],
  properties: {
    type: {
      type: 'string',
      enum: ['hrv', 'restingHr', 'sleep', 'steps', 'bodyWeight', 'calories', 'bodyFat', 'leanMass', 'waist'],
    },
    samples: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['date', 'value'],
        properties: {
          date: { type: 'string' },
          value: { type: 'number' },
        },
      },
    },
  },
} as const;

// Unknown body keys seen on a /health/sync request, before validation removes them.
const ignoredByRequest = new WeakMap<object, string[]>();

export async function healthRoutes(app: FastifyInstance) {
  app.get('/health-snapshots', async () => {
    return db.select().from(schema.healthSnapshots).orderBy(schema.healthSnapshots.date);
  });

  app.post<{
    Body: {
      date: string;
      restingHr?: number;
      hrv?: number;
      sleepHours?: number;
      calories?: number;
      proteinG?: number;
      steps?: number;
      bodyWeightKg?: number;
      bodyFatPct?: number;
      leanMassKg?: number;
      waistCm?: number;
    };
  }>('/health-snapshots', { schema: { body: healthSnapshotBody } }, async (req, reply) => {
    const { date, bodyFatPct, ...numbers } = req.body;
    if (!isCalendarDate(date)) return reply.status(400).send(BAD_DATE);
    // Same rule as /health/sync: a null, missing or zero value means "not
    // sent" (zero is never a real reading for these metrics), and body fat
    // goes through normalizeBodyFatPct. Only what is left is written.
    const fields: Record<string, number> = {};
    for (const [key, value] of Object.entries(numbers)) {
      if (value) fields[key] = value;
    }
    const fat = normalizeBodyFatPct(bodyFatPct);
    if (fat != null) fields.bodyFatPct = fat;

    // One row per day (unique index on date): when the day already has a row,
    // from a Health sync say, merge into it and leave every other column alone.
    const existing = db
      .select({ id: schema.healthSnapshots.id })
      .from(schema.healthSnapshots)
      .where(eq(schema.healthSnapshots.date, date))
      .get();
    if (existing) {
      if (Object.keys(fields).length > 0) {
        db.update(schema.healthSnapshots).set(fields).where(eq(schema.healthSnapshots.id, existing.id)).run();
      }
      const merged = db.select().from(schema.healthSnapshots).where(eq(schema.healthSnapshots.id, existing.id)).get();
      return reply.status(200).send(merged);
    }
    const result = db.insert(schema.healthSnapshots).values({ date, ...fields }).returning().get();
    return reply.status(201).send(result);
  });

  // iOS Shortcut / HealthKit sync endpoint (idempotent — upserts one day's row, today by default)
  app.post<{
    Body: {
      date?: string;
      dayOffset?: number;
      hrv?: number;
      restingHr?: number;
      sleepHours?: number;
      steps?: number;
      bodyWeightKg?: number;
      bodyWeightLbs?: number;
      calories?: number;
      proteinG?: number;
      bodyFatPct?: number;
      leanMassKg?: number;
      leanMassLbs?: number;
      waistCm?: number;
      waistIn?: number;
    };
  }>('/health/sync', {
    schema: { body: healthSyncBody },
    // Validation strips unknown keys without a word, so a misnamed Shortcut
    // field (say `weight` for `bodyWeightLbs`) just vanished. Note them first.
    preValidation: (req, _reply, done) => {
      const body = req.body as unknown;
      ignoredByRequest.set(req, body && typeof body === 'object' && !Array.isArray(body)
        ? Object.keys(body).filter(k => !(k in healthSyncBody.properties))
        : []);
      done();
    },
  }, async (req, reply) => {
    const ignoredFields = ignoredByRequest.get(req) ?? [];
    if (ignoredFields.length > 0) {
      req.log.warn({ ignoredFields }, `health/sync ignored unknown fields: ${ignoredFields.join(', ')}`);
    }
    // The user's calendar day, not the server's: Fly runs in UTC, so server-local
    // getters put an evening sync on tomorrow's row.
    const today = localDate();
    const raw = req.body;
    if (raw.date != null && raw.dayOffset != null) {
      return reply.status(400).send({ error: 'Send date or dayOffset, not both' });
    }
    const date = raw.date ?? addDays(today, raw.dayOffset ?? 0);
    if (raw.date != null && (!isCalendarDate(date) || date > today || date < addDays(today, -SYNC_MAX_DAYS_BACK))) {
      return reply.status(400).send({ error: `date must be a real day from ${addDays(today, -SYNC_MAX_DAYS_BACK)} to ${today}` });
    }
    // Treat 0 as null for metrics where zero is meaningless
    const hrv = raw.hrv || null;
    const restingHr = raw.restingHr || null;
    const sleepHours = raw.sleepHours || null;
    const steps = raw.steps || null;
    // Accept weight in lbs or kg — store as kg
    const bodyWeightKg = raw.bodyWeightLbs
      ? Math.round(lbsToKg(raw.bodyWeightLbs) * 100) / 100
      : (raw.bodyWeightKg || null);
    const calories = raw.calories || null;
    const proteinG = raw.proteinG || null;
    // Leanness (#132): body fat as percent or fraction; lean mass and waist in either unit
    const bodyFatPct = normalizeBodyFatPct(raw.bodyFatPct);
    const leanMassKg = raw.leanMassLbs
      ? Math.round(lbsToKg(raw.leanMassLbs) * 100) / 100
      : (raw.leanMassKg || null);
    const waistCm = raw.waistIn
      ? Math.round(inchesToCm(raw.waistIn) * 10) / 10
      : (raw.waistCm || null);

    const fields = { hrv, restingHr, sleepHours, steps, bodyWeightKg, calories, proteinG, bodyFatPct, leanMassKg, waistCm };
    const present = Object.entries(fields).filter(([, v]) => v != null).map(([k]) => k);
    const missing = Object.entries(fields).filter(([, v]) => v == null).map(([k]) => k);
    // Field names and counts only: the values are health data and must not
    // reach the logs (Fly retains and ships them).
    req.log.info(
      { date, present, missing, ignoredFields, receivedFieldCount: Object.keys(raw).length },
      `health/sync for ${date} — fields: ${present.join(', ') || 'none'}`
    );

    const existing = db.all<{ id: number }>(
      sql`SELECT id FROM health_snapshots WHERE date = ${date} LIMIT 1`
    );

    if (existing.length > 0) {
      db.run(sql`UPDATE health_snapshots SET
        resting_hr = COALESCE(${restingHr ?? null}, resting_hr),
        hrv = COALESCE(${hrv ?? null}, hrv),
        sleep_hours = COALESCE(${sleepHours ?? null}, sleep_hours),
        steps = COALESCE(${steps ?? null}, steps),
        body_weight_kg = COALESCE(${bodyWeightKg ?? null}, body_weight_kg),
        calories = COALESCE(${calories ?? null}, calories),
        protein_g = COALESCE(${proteinG ?? null}, protein_g),
        body_fat_pct = COALESCE(${bodyFatPct}, body_fat_pct),
        lean_mass_kg = COALESCE(${leanMassKg}, lean_mass_kg),
        waist_cm = COALESCE(${waistCm}, waist_cm)
        WHERE date = ${date}`);
      const updated = db.all<Record<string, unknown>>(
        sql`SELECT * FROM health_snapshots WHERE date = ${date} LIMIT 1`
      );
      req.log.info({ date, action: 'updated', fields: present }, `health/sync updated existing row for ${date}`);
      return reply.status(200).send({ ...updated[0], ignoredFields });
    }

    const result = db
      .insert(schema.healthSnapshots)
      .values({ date, hrv, restingHr, sleepHours, steps, bodyWeightKg, calories, proteinG, bodyFatPct, leanMassKg, waistCm })
      .returning()
      .get();
    req.log.info({ date, action: 'inserted', id: result.id, fields: present }, `health/sync inserted new row for ${date}`);
    return reply.status(201).send({ ...result, ignoredFields });
  });

  // Batch sync — upsert multiple days of HealthKit data at once
  app.post<{
    Body: {
      snapshots: Array<{
        date: string;
        hrv?: number;
        restingHr?: number;
        sleepHours?: number;
        steps?: number;
        bodyWeightKg?: number;
        calories?: number;
        proteinG?: number;
        bodyFatPct?: number;
        leanMassKg?: number;
        waistCm?: number;
      }>;
    };
  }>('/health/sync-batch', { schema: { body: syncBatchBody } }, async (req, reply) => {
    const { snapshots } = req.body;
    // All or nothing: one day that does not exist refuses the batch.
    if (!snapshots.every(s => isCalendarDate(s.date))) return reply.status(400).send(BAD_DATE);

    const dates = snapshots.map(s => s.date).sort();
    req.log.info({ count: snapshots.length, dateRange: `${dates[0]} → ${dates[dates.length - 1]}`, dates }, `health/sync-batch: ${snapshots.length} snapshots`);

    const results = db.transaction((tx) => {
      return snapshots.map((s) => {
        const existing = tx.all<{ id: number }>(
          sql`SELECT id FROM health_snapshots WHERE date = ${s.date} LIMIT 1`
        );

        if (existing.length > 0) {
          tx.run(sql`UPDATE health_snapshots SET
            resting_hr = COALESCE(${s.restingHr ?? null}, resting_hr),
            hrv = COALESCE(${s.hrv ?? null}, hrv),
            sleep_hours = COALESCE(${s.sleepHours ?? null}, sleep_hours),
            steps = COALESCE(${s.steps ?? null}, steps),
            body_weight_kg = COALESCE(${s.bodyWeightKg ?? null}, body_weight_kg),
            calories = COALESCE(${s.calories ?? null}, calories),
            protein_g = COALESCE(${s.proteinG ?? null}, protein_g),
            body_fat_pct = COALESCE(${normalizeBodyFatPct(s.bodyFatPct)}, body_fat_pct),
            lean_mass_kg = COALESCE(${s.leanMassKg ?? null}, lean_mass_kg),
            waist_cm = COALESCE(${s.waistCm ?? null}, waist_cm)
            WHERE date = ${s.date}`);
          return { date: s.date, action: 'updated' };
        } else {
          tx.run(sql`INSERT INTO health_snapshots (date, resting_hr, hrv, sleep_hours, steps, body_weight_kg, calories, protein_g, body_fat_pct, lean_mass_kg, waist_cm)
            VALUES (${s.date}, ${s.restingHr ?? null}, ${s.hrv ?? null}, ${s.sleepHours ?? null},
                    ${s.steps ?? null}, ${s.bodyWeightKg ?? null}, ${s.calories ?? null}, ${s.proteinG ?? null},
                    ${normalizeBodyFatPct(s.bodyFatPct)}, ${s.leanMassKg ?? null}, ${s.waistCm ?? null})`);
          return { date: s.date, action: 'inserted' };
        }
      });
    });

    const inserted = results.filter(r => r.action === 'inserted').length;
    const updated = results.filter(r => r.action === 'updated').length;
    req.log.info({ inserted, updated }, `health/sync-batch done: ${inserted} inserted, ${updated} updated`);
    return reply.status(200).send({ synced: results });
  });

  // Health Auto Export (iOS app) REST API automation — JSON, export version 2.
  // Takes the app's payload as-is; parsing lives in lib/health-auto-export.ts.
  // A daily total (one midnight-stamped reading) replaces the stored value: the
  // app re-sends yesterday and today, so yesterday's partial count becomes its
  // final count. A day built from part-day readings may be incomplete, so it
  // only ever raises the stored value. Days after today (Central) are skipped.
  // Old days are accepted on purpose (backfill). Fields the app doesn't send
  // are left alone.
  app.post<{ Body: AutoExportPayload }>('/health/auto-export', {
    bodyLimit: 1024 * 1024,
    schema: { body: { type: 'object', required: ['data'], properties: { data: { type: 'object' } } } },
  }, async (req, reply) => {
    const { days, wholeDays, ignoredMetrics, skippedReadings, ignoredDataTypes } = parseAutoExport(req.body);
    const today = localDate();
    const automation = req.headers['automation-name'];

    const applied: Array<{ date: string; action: 'inserted' | 'updated'; steps: number }> = [];
    const skippedFutureDays: string[] = [];
    db.transaction((tx) => {
      for (const date of [...days.keys()].sort()) {
        if (date > today) { skippedFutureDays.push(date); continue; }
        // 0 steps (after rounding) means "no data yet" here, same rule as /health/sync.
        const sent = Math.round(days.get(date)!.steps ?? 0);
        if (sent === 0) continue;
        const existing = tx.all<{ steps: number | null }>(sql`SELECT steps FROM health_snapshots WHERE date = ${date} LIMIT 1`);
        if (existing.length > 0) {
          const steps = wholeDays.has(date) ? sent : Math.max(sent, existing[0].steps ?? 0);
          tx.run(sql`UPDATE health_snapshots SET steps = ${steps} WHERE date = ${date}`);
          applied.push({ date, action: 'updated', steps });
        } else {
          tx.run(sql`INSERT INTO health_snapshots (date, steps) VALUES (${date}, ${sent})`);
          applied.push({ date, action: 'inserted', steps: sent });
        }
      }
    });

    const summary = { automation, applied, ignoredMetrics, ignoredDataTypes, skippedReadings, skippedFutureDays };
    // Dates and counts only: step values are health data and must not reach the logs.
    const logged = { ...summary, applied: applied.map(({ date, action }) => ({ date, action })) };
    if (ignoredMetrics.length || ignoredDataTypes.length || skippedReadings || skippedFutureDays.length) {
      req.log.warn(logged, `health/auto-export: ${applied.length} day(s) applied, some data ignored`);
    } else {
      req.log.info(logged, `health/auto-export: ${applied.length} day(s) applied`);
    }
    return reply.status(200).send(summary);
  });

  // Bulk import raw HealthKit samples — one metric type at a time.
  // The Shortcut dumps raw samples; the server aggregates by date.
  app.post<{
    Body: {
      type: 'hrv' | 'restingHr' | 'sleep' | 'steps' | 'bodyWeight' | 'calories' | 'bodyFat' | 'leanMass' | 'waist';
      samples: Array<{ date: string; value: number }>;
    };
  }>('/health/import-samples', { schema: { body: importSamplesBody } }, async (req, reply) => {
    const { type, samples } = req.body;
    req.log.info({ type, sampleCount: samples.length }, `health/import-samples: ${samples.length} ${type} samples`);

    const columnMap: Record<string, string> = {
      hrv: 'hrv',
      restingHr: 'resting_hr',
      sleep: 'sleep_hours',
      steps: 'steps',
      bodyWeight: 'body_weight_kg',
      calories: 'calories',
      bodyFat: 'body_fat_pct',
      leanMass: 'lean_mass_kg',
      waist: 'waist_cm',
    };
    const column = columnMap[type];
    if (!column) {
      return reply.status(400).send({ error: `Unknown type: ${type}. Valid: ${Object.keys(columnMap).join(', ')}` });
    }

    // Aggregate by date: avg for hrv/restingHr, sum for steps/sleep/calories, latest for bodyWeight
    // A sample is filed under the day written at the start of its date (a
    // timestamp keeps its own calendar day). One whose day is not a real date
    // is skipped and counted, not stored under a junk key.
    const byDate = new Map<string, number[]>();
    let samplesSkipped = 0;
    for (const s of samples) {
      const dateKey = (s.date ?? '').slice(0, 10); // normalize to YYYY-MM-DD
      if (!isCalendarDate(dateKey) || s.value == null || isNaN(s.value)) {
        samplesSkipped++;
        continue;
      }
      if (!byDate.has(dateKey)) byDate.set(dateKey, []);
      byDate.get(dateKey)!.push(s.value);
    }

    const aggregated = new Map<string, number>();
    for (const [date, values] of byDate) {
      let agg: number;
      switch (type) {
        case 'steps':
        case 'sleep':
        case 'calories':
          agg = values.reduce((a, b) => a + b, 0);
          break;
        case 'bodyWeight':
        case 'leanMass':
        case 'waist':
          agg = values[values.length - 1]; // latest reading
          break;
        case 'bodyFat': {
          const pct = normalizeBodyFatPct(values[values.length - 1]);
          if (pct == null) continue; // implausible reading: skip the day
          agg = pct;
          break;
        }
        default: // hrv, restingHr — daily average
          agg = Math.round(values.reduce((a, b) => a + b, 0) / values.length);
          break;
      }
      aggregated.set(date, Math.round(agg * 100) / 100);
    }

    // Upsert all dates in a transaction
    const results = db.transaction((tx) => {
      let inserted = 0;
      let updated = 0;
      for (const [date, value] of aggregated) {
        const existing = tx.all<{ id: number }>(
          sql`SELECT id FROM health_snapshots WHERE date = ${date} LIMIT 1`
        );
        if (existing.length > 0) {
          tx.run(sql`UPDATE health_snapshots SET ${sql.raw(column)} = ${value} WHERE date = ${date}`);
          updated++;
        } else {
          tx.run(sql`INSERT INTO health_snapshots (date, ${sql.raw(column)}) VALUES (${date}, ${value})`);
          inserted++;
        }
      }
      return { inserted, updated };
    });

    req.log.info({ type, ...results, daysAggregated: aggregated.size }, `health/import-samples done: ${results.inserted} inserted, ${results.updated} updated across ${aggregated.size} days`);
    return reply.status(200).send({
      type,
      samplesReceived: samples.length,
      samplesSkipped,
      daysAggregated: aggregated.size,
      ...results,
    });
  });

  // Import Apple Health export zip (Settings > Health > Export All Health Data)
  const MISSING_METRIC_WINDOW_DAYS = 14;
  // The route-level bodyLimit is what actually stops the upload: Fastify rejects on
  // Content-Length up front and, for chunked bodies, aborts reading as soon as the
  // running total passes the limit, so an oversized zip is never buffered. The 256MB
  // prod machine can't take big exports; those go through scripts/import-apple-health.mts.
  const maxImportMb = Number(process.env.HEALTH_IMPORT_MAX_MB) > 0 ? Number(process.env.HEALTH_IMPORT_MAX_MB) : 25;
  const maxImportBytes = Math.floor(maxImportMb * 1024 * 1024);
  app.post('/health/import-apple', {
    bodyLimit: maxImportBytes,
    errorHandler: (err, req, reply) => {
      if (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
        return reply.status(413).send({
          error: `Export is too large to upload (limit ${maxImportMb} MB). Import it from a computer instead: run \`npx tsx scripts/import-apple-health.mts <export.zip> --apply\` (see HEALTHKIT.md).`,
        });
      }
      return reply.send(err);
    },
  }, async (req, reply) => {
    const zipBuffer = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(req.body as string, 'binary');

    if (zipBuffer.length < 100) {
      return reply.status(400).send({ error: 'Invalid zip data' });
    }

    const { snapshots, stats } = await parseHealthExportZip(zipBuffer);

    if (snapshots.length === 0) {
      return reply.status(400).send({ error: 'No health records found in export' });
    }

    // Upsert all snapshots in a transaction
    const results = db.transaction((tx) => {
      let inserted = 0;
      let updated = 0;

      for (const s of snapshots) {
        const existing = tx.all<{ id: number }>(
          sql`SELECT id FROM health_snapshots WHERE date = ${s.date} LIMIT 1`
        );

        if (existing.length > 0) {
          tx.run(sql`UPDATE health_snapshots SET
            resting_hr = COALESCE(${s.restingHr}, resting_hr),
            hrv = COALESCE(${s.hrv}, hrv),
            sleep_hours = COALESCE(${s.sleepHours}, sleep_hours),
            steps = COALESCE(${s.steps}, steps),
            body_weight_kg = COALESCE(${s.bodyWeightKg}, body_weight_kg),
            calories = COALESCE(${s.calories}, calories),
            protein_g = COALESCE(${s.proteinG}, protein_g),
            body_fat_pct = COALESCE(${s.bodyFatPct}, body_fat_pct),
            lean_mass_kg = COALESCE(${s.leanMassKg}, lean_mass_kg),
            waist_cm = COALESCE(${s.waistCm}, waist_cm)
            WHERE date = ${s.date}`);
          updated++;
        } else {
          tx.run(sql`INSERT INTO health_snapshots (date, resting_hr, hrv, sleep_hours, steps, body_weight_kg, calories, protein_g, body_fat_pct, lean_mass_kg, waist_cm)
            VALUES (${s.date}, ${s.restingHr}, ${s.hrv}, ${s.sleepHours},
                    ${s.steps}, ${s.bodyWeightKg}, ${s.calories}, ${s.proteinG},
                    ${s.bodyFatPct}, ${s.leanMassKg}, ${s.waistCm})`);
          inserted++;
        }
      }

      return { inserted, updated };
    });

    const dateRange = `${snapshots[0].date} to ${snapshots[snapshots.length - 1].date}`;
    const latestByMetric = computeLatestByMetric(snapshots);
    const missingMetrics = computeMissingMetrics(snapshots, MISSING_METRIC_WINDOW_DAYS);
    if (missingMetrics.length > 0) {
      req.log.warn(
        { missingMetrics, sampleCounts: stats },
        `health/import-apple: no ${missingMetrics.map(m => m.metric).join(', ')} in the last ${MISSING_METRIC_WINDOW_DAYS} days of the export`,
      );
    }

    return reply.status(200).send({
      daysProcessed: snapshots.length,
      dateRange,
      ...results,
      sampleCounts: stats,
      latestByMetric,
      missingMetrics,
    });
  });
}
