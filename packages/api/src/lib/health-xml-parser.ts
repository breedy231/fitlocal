import { createInterface } from 'readline';
import { spawn, execFile } from 'child_process';
import { promisify } from 'util';
import { writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { lbsToKg, inchesToCm, normalizeBodyFatPct } from 'fitlocal-shared';

// HealthKit type identifiers we care about
const TYPE_MAP: Record<string, string> = {
  'HKQuantityTypeIdentifierHeartRateVariabilitySDNN': 'hrv',
  'HKQuantityTypeIdentifierRestingHeartRate': 'restingHr',
  'HKQuantityTypeIdentifierStepCount': 'steps',
  'HKQuantityTypeIdentifierBodyMass': 'bodyWeight',
  'HKQuantityTypeIdentifierDietaryEnergyConsumed': 'calories',
  'HKQuantityTypeIdentifierDietaryProtein': 'protein',
  'HKCategoryTypeIdentifierSleepAnalysis': 'sleep',
  // Leanness (#132)
  'HKQuantityTypeIdentifierBodyFatPercentage': 'bodyFat',
  'HKQuantityTypeIdentifierLeanBodyMass': 'leanMass',
  'HKQuantityTypeIdentifierWaistCircumference': 'waist',
};

// Extract YYYY-MM-DD from a HealthKit date string like "2026-03-25 22:00:00 -0500"
// without converting through UTC (which shifts late-night times to the next day)
function extractLocalDate(dateStr: string): string | null {
  const match = dateStr.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  // Fallback: try ISO parse but this may shift timezone. An unparseable date
  // returns null (record skipped) instead of throwing mid-stream.
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

export interface DaySnapshot {
  date: string;
  hrv: number | null;
  restingHr: number | null;
  sleepHours: number | null;
  steps: number | null;
  bodyWeightKg: number | null;
  calories: number | null;
  proteinG: number | null;
  bodyFatPct: number | null;
  leanMassKg: number | null;
  waistCm: number | null;
}

interface RawSample {
  type: string;
  date: string; // YYYY-MM-DD
  value: number;
}

export interface SleepInterval {
  date: string; // attributed date (wake-up date)
  startMs: number;
  endMs: number;
  creationDate: string; // groups segments into sessions
  sourceName: string;
}

// Parse a single <Record .../> line from the XML using regex (streaming, no DOM needed)
function parseRecordLine(line: string): RawSample | null {
  // Extract type attribute
  const typeMatch = line.match(/type="([^"]+)"/);
  if (!typeMatch) return null;

  const hkType = typeMatch[1];
  const metricKey = TYPE_MAP[hkType];
  if (!metricKey) return null;

  // Sleep handled separately — skip here
  if (metricKey === 'sleep') return null;

  // Quantity types — extract value and startDate
  const valueMatch = line.match(/value="([^"]+)"/);
  const dateMatch = line.match(/startDate="([^"]+)"/);
  if (!valueMatch || !dateMatch) return null;

  const value = parseFloat(valueMatch[1]);
  // Below zero is a broken source, not data: it must not enter a sum, an
  // average or latestByMetric. Zero stays; the writer treats it as "not sent".
  if (isNaN(value) || value < 0) return null;

  // Use the local date from the string (YYYY-MM-DD) to avoid UTC timezone shift
  const date = extractLocalDate(dateMatch[1]);
  if (!date) return null;

  // Unit conversions
  let finalValue = value;
  if (metricKey === 'calories') {
    // HealthKit stores dietary energy in kcal already, but check unit
    const unitMatch = line.match(/unit="([^"]+)"/);
    if (unitMatch && unitMatch[1] === 'kJ') {
      finalValue = value / 4.184; // kJ to kcal
    }
  }
  if (metricKey === 'bodyWeight' || metricKey === 'leanMass') {
    const unitMatch = line.match(/unit="([^"]+)"/);
    if (unitMatch && unitMatch[1] === 'lb') {
      finalValue = lbsToKg(value); // lbs to kg
    }
  }
  if (metricKey === 'bodyFat') {
    // Export stores a fraction with unit="%" (0.185 = 18.5%)
    const pct = normalizeBodyFatPct(value);
    if (pct == null) return null;
    finalValue = pct;
  }
  if (metricKey === 'waist') {
    const unit = line.match(/unit="([^"]+)"/)?.[1];
    if (unit === 'in') finalValue = inchesToCm(value);
    else if (unit === 'm') finalValue = value * 100;
    else if (unit === 'ft') finalValue = inchesToCm(value * 12);
    // 'cm' stays as is
  }

  return { type: metricKey, date, value: finalValue };
}

function parseSleepLine(line: string): SleepInterval | null {
  const valueMatch = line.match(/value="([^"]+)"/);
  if (!valueMatch) return null;
  const val = valueMatch[1];
  // Skip InBed, Awake, and legacy value "0" (InBed)
  if (val === 'HKCategoryValueSleepAnalysisInBed' || val === '0') return null;
  if (val.includes('Awake')) return null;

  const startMatch = line.match(/startDate="([^"]+)"/);
  const endMatch = line.match(/endDate="([^"]+)"/);
  const creationMatch = line.match(/creationDate="([^"]+)"/);
  if (!startMatch || !endMatch) return null;

  const start = new Date(startMatch[1]);
  const end = new Date(endMatch[1]);
  if (end.getTime() <= start.getTime()) return null;

  const creationDate = creationMatch ? creationMatch[1] : endMatch[1];
  const sourceMatch = line.match(/sourceName="([^"]+)"/);
  const sourceName = sourceMatch ? sourceMatch[1] : 'unknown';
  // Date will be assigned at session level, not per-segment
  return { date: '', startMs: start.getTime(), endMs: end.getTime(), creationDate, sourceName };
}

// Defense-in-depth safety net: a single date should never exceed this many sleep hours
const MAX_SLEEP_HOURS = 16;

// Merge overlapping intervals and return total hours
export function mergeAndSumSleepHours(intervals: SleepInterval[]): number {
  if (intervals.length === 0) return 0;
  // Sort by start time
  intervals.sort((a, b) => a.startMs - b.startMs);
  const merged: { start: number; end: number }[] = [{ start: intervals[0].startMs, end: intervals[0].endMs }];
  for (let i = 1; i < intervals.length; i++) {
    const last = merged[merged.length - 1];
    if (intervals[i].startMs <= last.end) {
      // Overlapping — extend
      last.end = Math.max(last.end, intervals[i].endMs);
    } else {
      merged.push({ start: intervals[i].startMs, end: intervals[i].endMs });
    }
  }
  const totalMs = merged.reduce((sum, m) => sum + (m.end - m.start), 0);
  return totalMs / (1000 * 60 * 60);
}

/**
 * Given intervals from multiple sources (e.g. Apple Watch + a third-party sleep app),
 * pick the source whose merged interval total is the highest and return only its intervals.
 * This eliminates double-counting when two apps record the same night independently.
 *
 * Trade-off: if a user genuinely uses one app for naps and another for nights on the same
 * attributed date, the smaller source is dropped — accepted to eliminate impossible totals.
 */
export function pickBestSourceIntervals(intervals: SleepInterval[]): SleepInterval[] {
  if (intervals.length === 0) return [];

  // Group by sourceName
  const bySource = new Map<string, SleepInterval[]>();
  for (const si of intervals) {
    if (!bySource.has(si.sourceName)) bySource.set(si.sourceName, []);
    bySource.get(si.sourceName)!.push(si);
  }

  // Single source — return as-is
  if (bySource.size === 1) return intervals;

  // Pick source with max merged hours; tie-break by lexicographically smallest name
  let bestSource = '';
  let bestHours = -1;
  for (const [sourceName, sourceIntervals] of bySource) {
    const hours = mergeAndSumSleepHours([...sourceIntervals]); // copy to avoid mutation
    if (hours > bestHours || (hours === bestHours && sourceName < bestSource)) {
      bestHours = hours;
      bestSource = sourceName;
    }
  }

  return bySource.get(bestSource)!;
}

/**
 * Group sleep intervals into sessions by creationDate, then attribute each session to
 * its wake-up date (the local date of the latest segment's creationDate). Preserves the
 * same attribution logic as the original inline code in parseHealthExportZip.
 */
export function groupSleepByDate(intervals: SleepInterval[]): Map<string, SleepInterval[]> {
  const sleepSessions = new Map<string, SleepInterval[]>();
  for (const si of intervals) {
    if (!sleepSessions.has(si.creationDate)) sleepSessions.set(si.creationDate, []);
    sleepSessions.get(si.creationDate)!.push(si);
  }

  const sleepByDate = new Map<string, SleepInterval[]>();
  for (const [, segments] of sleepSessions) {
    // Attribute session to the local date of the latest segment's creation date
    // (creationDate is when Apple Watch uploaded, always after wake-up on the same local date)
    const latestSegment = segments.reduce((a, b) => b.endMs > a.endMs ? b : a);
    const sessionDate = extractLocalDate(latestSegment.creationDate);
    if (!sessionDate) continue;

    if (!sleepByDate.has(sessionDate)) sleepByDate.set(sessionDate, []);
    sleepByDate.get(sessionDate)!.push(...segments);
  }

  return sleepByDate;
}

/**
 * Compute the canonical sleep hours for a set of intervals attributed to one date:
 * 1. Pick the best single source (eliminates multi-source double-counting)
 * 2. Merge overlapping segments (handles fragmented staged-sleep from one app)
 * 3. Clamp to MAX_SLEEP_HOURS (defense-in-depth)
 */
export function computeSleepHoursForDate(intervals: SleepInterval[]): number {
  const best = pickBestSourceIntervals(intervals);
  const hours = mergeAndSumSleepHours(best);
  return Math.min(hours, MAX_SLEEP_HOURS);
}

// Steps per source, per 15-minute slot: slot number -> source name -> steps
export type StepSlots = Map<number, Map<string, number>>;

const STEP_SLOT_MS = 15 * 60 * 1000;
const MAX_STEP_SAMPLE_MS = 24 * 60 * 60 * 1000;

/**
 * Add one step sample to its day's slots. A sample that crosses slots is split by
 * time. One with no usable end time, or an implausibly long span, counts whole in
 * the slot where it starts.
 */
export function addStepSample(slots: StepSlots, source: string, startMs: number, endMs: number, steps: number): void {
  const add = (slot: number, value: number) => {
    let bySource = slots.get(slot);
    if (!bySource) slots.set(slot, (bySource = new Map()));
    bySource.set(source, (bySource.get(source) ?? 0) + value);
  };

  const span = endMs - startMs;
  if (!(span > 0) || span > MAX_STEP_SAMPLE_MS) {
    add(Math.floor(startMs / STEP_SLOT_MS), steps);
    return;
  }
  for (let from = startMs; from < endMs; ) {
    const slot = Math.floor(from / STEP_SLOT_MS);
    const to = Math.min((slot + 1) * STEP_SLOT_MS, endMs);
    add(slot, (steps * (to - from)) / span);
    from = to;
  }
}

/**
 * A day's steps without counting phone and watch twice: each slot takes its highest
 * source. One source for the whole day would lose the hours when only the other
 * device was worn or carried. This is close to the Health app's total, not equal.
 */
export function sumStepSlots(slots: StepSlots): number {
  let total = 0;
  for (const bySource of slots.values()) total += Math.max(...bySource.values());
  return Math.round(total);
}

const execFileAsync = promisify(execFile);

/**
 * Parse an Apple Health export zip. Accepts the zip bytes or a path to a zip file
 * (the local import script passes a path so a 100MB+ zip is never held in memory).
 * Only export.xml is read, streamed straight out of the archive through
 * `unzip -p`: nothing is extracted to disk and the event loop is never blocked.
 */
export async function parseHealthExportZip(zip: Buffer | string): Promise<{
  snapshots: DaySnapshot[];
  stats: Record<string, number>;
}> {
  let tmpDir: string | null = null;
  let zipPath: string;
  if (typeof zip === 'string') {
    zipPath = zip;
  } else {
    tmpDir = mkdtempSync(join(tmpdir(), 'fitlocal-health-'));
    zipPath = join(tmpDir, 'export.zip');
    writeFileSync(zipPath, zip);
  }

  try {
    return await parseExportXmlFromZip(zipPath);
  } finally {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  }
}

// Find the export.xml entry (root or apple_health_export/). Not export_cda.xml.
async function findExportXmlEntry(zipPath: string): Promise<string> {
  let listing: string;
  try {
    ({ stdout: listing } = await execFileAsync('unzip', ['-Z1', zipPath], { maxBuffer: 64 * 1024 * 1024 }));
  } catch (e: any) {
    throw new Error(`Failed to read zip: ${e.message}`, { cause: e });
  }
  const entries = listing.split('\n').map((l) => l.trim()).filter(Boolean);
  const matches = entries.filter((n) => n === 'export.xml' || n.endsWith('/export.xml'));
  if (matches.length === 0) throw new Error('No export.xml found in zip');
  matches.sort((x, y) => x.split('/').length - y.split('/').length);
  return matches[0];
}

// Caps for the streamed export.xml (see parseExportXmlFromZip). Characters, not
// bytes, since the stream is decoded as UTF-8; close enough for a safety cap.
const MAX_XML_BYTES = Number(process.env.HEALTH_IMPORT_MAX_XML_GB || 4) * 1e9;
const MAX_LINE_CHARS = 64 * 1024;

async function parseExportXmlFromZip(zipPath: string): Promise<{
  snapshots: DaySnapshot[];
  stats: Record<string, number>;
}> {
  const entry = await findExportXmlEntry(zipPath);

  // unzip treats entry arguments as wildcard patterns; escape *, ? and [ so a
  // folder name like "Health [old]/" still matches literally.
  const pattern = entry.replace(/[[*?]/g, (c) => `[${c}]`);
  const child = spawn('unzip', ['-p', zipPath, pattern], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { if (stderr.length < 4096) stderr += d; });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  exited.catch(() => { /* surfaced below */ });

  // Stream-parse the XML line by line (export.xml can be 1GB+)
  // Aggregate directly into byDate to avoid accumulating millions of samples in memory
  const byDate = new Map<string, {
    hrv: number[]; restingHr: number[];
    steps: StepSlots; bodyWeight: number[]; calories: number[]; protein: number[];
    bodyFat: number[]; leanMass: number[]; waist: number[];
  }>();
  const sleepIntervals: SleepInterval[] = [];
  const stats: Record<string, number> = {};

  const rl = createInterface({
    input: child.stdout.setEncoding('utf-8'),
    crlfDelay: Infinity,
  });

  // A small zip can expand to gigabytes. Real exports are about 1-3 GB with one
  // record per line, so stop past MAX_XML_BYTES and skip absurdly long lines
  // (readline still buffers a line until its newline, hence the byte cap).
  let xmlBytes = 0;
  let tooBig = false;
  child.stdout.on('data', (chunk: string) => {
    xmlBytes += chunk.length;
    if (xmlBytes > MAX_XML_BYTES && !tooBig) {
      tooBig = true;
      child.kill();
      rl.close();
    }
  });

  try {
    for await (const line of rl) {
      if (line.length > MAX_LINE_CHARS) continue;
      const trimmed = line.trim();
      if (!trimmed.startsWith('<Record ')) continue;

      // Check for sleep records first
      if (trimmed.includes('SleepAnalysis')) {
        const interval = parseSleepLine(trimmed);
        if (interval) {
          sleepIntervals.push(interval);
          stats['sleep'] = (stats['sleep'] || 0) + 1;
        }
        continue;
      }

      const sample = parseRecordLine(trimmed);
      if (sample) {
        if (!byDate.has(sample.date)) {
          byDate.set(sample.date, { hrv: [], restingHr: [], steps: new Map(), bodyWeight: [], calories: [], protein: [], bodyFat: [], leanMass: [], waist: [] });
        }
        const day = byDate.get(sample.date)!;
        if (sample.type === 'steps') {
          const startMs = Date.parse(trimmed.match(/startDate="([^"]+)"/)![1]);
          if (isNaN(startMs)) continue;
          const endMs = Date.parse(trimmed.match(/endDate="([^"]+)"/)?.[1] ?? '');
          const source = trimmed.match(/sourceName="([^"]+)"/)?.[1] ?? 'unknown';
          addStepSample(day.steps, source, startMs, endMs, sample.value);
        } else {
          (day as any)[sample.type].push(sample.value);
        }
        stats[sample.type] = (stats[sample.type] || 0) + 1;
      }
    }

  } finally {
    // Never leave unzip blocked on a full pipe if the loop threw or stopped early.
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  if (tooBig) {
    throw new Error(`export.xml is larger than ${Math.round(MAX_XML_BYTES / 1e9)} GB unpacked; use scripts/import-apple-health.mts instead`);
  }

  let code: number | null;
  try {
    code = await exited;
  } catch (e: any) {
    throw new Error(`Failed to unzip: ${e.message}`, { cause: e });
  }
  if (code !== 0) throw new Error(`Failed to unzip export.xml (exit ${code}): ${stderr.trim()}`);

  // Group sleep segments into sessions by creationDate, attribute each to its wake-up date,
  // then pick the best single source per date to eliminate multi-source double-counting.
  const sleepByDate = groupSleepByDate(sleepIntervals);

  // Collect all dates
  const allDates = new Set([...byDate.keys(), ...sleepByDate.keys()]);

  const snapshots: DaySnapshot[] = [];
  for (const date of allDates) {
    const day = byDate.get(date);
    const sleepInts = sleepByDate.get(date);
    const sleepHours = sleepInts ? computeSleepHoursForDate(sleepInts) : 0;

    snapshots.push({
      date,
      hrv: day?.hrv.length ? Math.round(day.hrv.reduce((a, b) => a + b, 0) / day.hrv.length) : null,
      restingHr: day?.restingHr.length ? Math.round(day.restingHr.reduce((a, b) => a + b, 0) / day.restingHr.length) : null,
      sleepHours: sleepHours > 0 ? Math.round(sleepHours * 100) / 100 : null,
      steps: day?.steps.size ? sumStepSlots(day.steps) : null,
      bodyWeightKg: day?.bodyWeight.length ? Math.round(day.bodyWeight[day.bodyWeight.length - 1] * 100) / 100 : null,
      calories: day?.calories.length ? Math.round(day.calories.reduce((a, b) => a + b, 0)) : null,
      proteinG: day?.protein.length ? Math.round(day.protein.reduce((a, b) => a + b, 0) * 10) / 10 : null,
      // Latest reading of the day, like body weight
      bodyFatPct: day?.bodyFat.length ? day.bodyFat[day.bodyFat.length - 1] : null,
      leanMassKg: day?.leanMass.length ? Math.round(day.leanMass[day.leanMass.length - 1] * 100) / 100 : null,
      waistCm: day?.waist.length ? Math.round(day.waist[day.waist.length - 1] * 10) / 10 : null,
    });
  }

  // Sort by date
  snapshots.sort((a, b) => a.date.localeCompare(b.date));

  return { snapshots, stats };
}

/**
 * For each metric, find the most recent date that had a non-null value.
 * Returns a map from stat key to YYYY-MM-DD date string.
 * Keys: hrv, restingHr, steps, bodyWeight, calories, protein, sleep
 * Only keys with at least one non-null value are included.
 */
export function computeLatestByMetric(snapshots: DaySnapshot[]): Record<string, string> {
  const latest: Record<string, string> = {};

  const fieldToKey: Array<[keyof DaySnapshot, string]> = [
    ['hrv', 'hrv'],
    ['restingHr', 'restingHr'],
    ['steps', 'steps'],
    ['bodyWeightKg', 'bodyWeight'],
    ['calories', 'calories'],
    ['proteinG', 'protein'],
    ['sleepHours', 'sleep'],
    ['bodyFatPct', 'bodyFat'],
    ['leanMassKg', 'leanMass'],
    ['waistCm', 'waist'],
  ];

  for (const snapshot of snapshots) {
    for (const [field, key] of fieldToKey) {
      if (snapshot[field] !== null && snapshot[field] !== undefined) {
        if (!(key in latest) || snapshot.date > latest[key]) {
          latest[key] = snapshot.date;
        }
      }
    }
  }

  return latest;
}

export interface MissingMetric {
  metric: string; // same keys as computeLatestByMetric
  latestDate: string | null; // last date with data anywhere in the export, or null if never
  windowStart: string;
  windowEnd: string;
}

const EXPECTED_METRICS = ['bodyWeight', 'steps', 'calories', 'protein', 'hrv', 'restingHr', 'sleep'] as const;

/**
 * Expected metrics with no data in the last `windowDays` days of the export.
 * The window ends at the export's own last date, not today, so an old export
 * doesn't flag everything. Issue #90: a scale or the MyFitnessPal Shortcut can
 * stop writing to HealthKit silently, and a "successful" import hid it for months.
 */
export function computeMissingMetrics(snapshots: DaySnapshot[], windowDays = 14): MissingMetric[] {
  if (snapshots.length === 0) return [];
  const windowEnd = snapshots.reduce((max, s) => (s.date > max ? s.date : max), snapshots[0].date);
  const start = new Date(windowEnd + 'T12:00:00Z');
  start.setUTCDate(start.getUTCDate() - (windowDays - 1));
  const windowStart = start.toISOString().slice(0, 10);

  const latest = computeLatestByMetric(snapshots);
  return EXPECTED_METRICS
    .filter(metric => !latest[metric] || latest[metric] < windowStart)
    .map(metric => ({ metric, latestDate: latest[metric] ?? null, windowStart, windowEnd }));
}
