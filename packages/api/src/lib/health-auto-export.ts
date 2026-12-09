// Health Auto Export (iOS app) "REST API" automation payload → per-day health values.
//
// The app POSTs JSON version 2 shaped like:
//   { "data": { "metrics": [ { "name": "step_count", "units": "count",
//       "data": [ { "date": "2026-12-08 00:00:00 -0600", "qty": 8500, "source": "…" } ] } ] } }
// `date` is "yyyy-MM-dd HH:mm:ss Z" in the phone's own time zone, so its first ten
// characters are the phone's calendar day (America/Chicago for this user).
//
// Only metrics in METRICS are stored; anything else is reported back as ignored so a
// misconfigured automation is visible in the app's Activity Log.

export interface AutoExportPoint {
  date?: unknown;
  qty?: unknown;
}

export interface AutoExportMetric {
  name?: unknown;
  units?: unknown;
  data?: unknown;
}

export interface AutoExportPayload {
  data?: { metrics?: unknown; [k: string]: unknown };
  [k: string]: unknown;
}

export type DayColumn = 'steps';

// Health Auto Export metric name → health_snapshots field. Readings inside one day
// are summed: with "Summarize Data" on and daily grouping there is one reading per
// day, and with hourly grouping the hours add up to the day.
const METRICS: Record<string, { field: DayColumn; units: string[] }> = {
  step_count: { field: 'steps', units: ['count', 'steps', ''] },
};

export interface ParsedAutoExport {
  /** date (YYYY-MM-DD) → field → value */
  days: Map<string, Partial<Record<DayColumn, number>>>;
  /** metric names that were sent but are not stored */
  ignoredMetrics: string[];
  /** readings dropped (bad date, non-number qty, unexpected units) */
  skippedReadings: number;
  /** top-level data keys other than metrics that had content (e.g. workouts) */
  ignoredDataTypes: string[];
}

const DAY_RE = /^(\d{4}-\d{2}-\d{2})(?:[ T]|$)/;

// True for a real calendar day ("2026-02-31" is not).
function isRealDate(date: string): boolean {
  const ms = Date.parse(`${date}T12:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

export function parseAutoExport(body: AutoExportPayload): ParsedAutoExport {
  const days = new Map<string, Partial<Record<DayColumn, number>>>();
  const ignored = new Set<string>();
  let skippedReadings = 0;

  const data = body?.data && typeof body.data === 'object' ? body.data : {};
  const ignoredDataTypes = Object.entries(data)
    .filter(([k, v]) => k !== 'metrics' && Array.isArray(v) && v.length > 0)
    .map(([k]) => k);

  const metrics = Array.isArray(data.metrics) ? (data.metrics as AutoExportMetric[]) : [];
  for (const metric of metrics) {
    const name = typeof metric?.name === 'string' ? metric.name : '';
    const spec = METRICS[name];
    if (!spec) {
      if (name) ignored.add(name);
      continue;
    }
    const units = typeof metric.units === 'string' ? metric.units.toLowerCase() : '';
    const points = Array.isArray(metric.data) ? (metric.data as AutoExportPoint[]) : [];
    if (!spec.units.includes(units)) {
      skippedReadings += points.length;
      continue;
    }
    for (const p of points) {
      const day = typeof p?.date === 'string' ? DAY_RE.exec(p.date)?.[1] : undefined;
      const qty = typeof p?.qty === 'number' && Number.isFinite(p.qty) ? p.qty : null;
      if (!day || !isRealDate(day) || qty == null || qty < 0) {
        skippedReadings++;
        continue;
      }
      const row = days.get(day) ?? {};
      row[spec.field] = (row[spec.field] ?? 0) + qty;
      days.set(day, row);
    }
  }

  return { days, ignoredMetrics: [...ignored], skippedReadings, ignoredDataTypes };
}
