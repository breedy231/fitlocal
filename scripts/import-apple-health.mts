#!/usr/bin/env tsx
/**
 * Local Apple Health export importer.
 *
 *   npx tsx scripts/import-apple-health.mts <export.zip> [--apply] [--include-steps]
 *                                          [--from YYYY-MM-DD] [--to YYYY-MM-DD]
 *                                          [--api <base-url>] [--chunk <n>]
 *
 * Parses the zip on THIS machine with the same parser the API uses, then POSTs the
 * days to /health/sync-batch in chunks. The web Settings upload rejects big exports
 * (the prod machine only has 256MB RAM); use this instead.
 *
 * Default is a DRY RUN: prints a per-day summary and sends nothing. Add --apply to post.
 * Skips future-dated days and days under 300 kcal. Steps are left out unless
 * --include-steps (they are an estimate and would replace the stored totals).
 *
 * Needs `npm run build -w packages/shared` once (the parser imports fitlocal-shared).
 * Config: FITLOCAL_API_KEY from the repo .env (or the environment). API base is
 * --api, else FITLOCAL_API_URL, else prod (https://fitlocal-app.fly.dev/api).
 */
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseHealthExportZip, type DaySnapshot } from '../packages/api/src/lib/health-xml-parser.js';

const MIN_CALORIES = 300;
const DEFAULT_API = 'https://fitlocal-app.fly.dev/api';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

// Minimal .env reader (KEY=value lines); existing environment wins.
function loadEnv(file: string) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf-8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || m[1] in process.env) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

function localToday(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseArgs(argv: string[]) {
  const opts = { zip: '', apply: false, includeSteps: false, from: '', to: '', api: '', chunk: 100 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => argv[++i] ?? die(`Missing value for ${a}`);
    if (a === '--apply') opts.apply = true;
    else if (a === '--include-steps') opts.includeSteps = true;
    else if (a === '--from') opts.from = val();
    else if (a === '--to') opts.to = val();
    else if (a === '--api') opts.api = val();
    else if (a === '--chunk') opts.chunk = Number(val());
    else if (a.startsWith('--')) die(`Unknown option ${a}`);
    else if (!opts.zip) opts.zip = a;
    else die(`Unexpected argument ${a}`);
  }
  if (!opts.zip) die('Usage: npx tsx scripts/import-apple-health.mts <export.zip> [--apply] [--include-steps] [--from YYYY-MM-DD] [--to YYYY-MM-DD]');
  if (!existsSync(opts.zip)) die(`File not found: ${opts.zip}`);
  for (const k of ['from', 'to'] as const) {
    if (opts[k] && !DATE_RE.test(opts[k])) die(`--${k} must be YYYY-MM-DD`);
  }
  if (!Number.isInteger(opts.chunk) || opts.chunk < 1) die('--chunk must be a positive integer');
  return opts;
}

const fmt = (v: number | null, d = 0) => (v == null ? '-' : v.toFixed(d));

async function main() {
  loadEnv(path.join(REPO_ROOT, '.env'));
  const opts = parseArgs(process.argv.slice(2));
  const today = localToday();

  console.log(`Parsing ${opts.zip} (this can take a few minutes for big exports)...`);
  const { snapshots, stats } = await parseHealthExportZip(path.resolve(opts.zip));
  console.log(`Parsed ${snapshots.length} days. Samples: ${JSON.stringify(stats)}`);

  const skipped = { future: 0, lowCalories: 0, outOfRange: 0 };
  const days: DaySnapshot[] = [];
  for (const s of snapshots) {
    if (s.date > today) { skipped.future++; continue; }
    if ((opts.from && s.date < opts.from) || (opts.to && s.date > opts.to)) { skipped.outOfRange++; continue; }
    let d: DaySnapshot = opts.includeSteps ? s : { ...s, steps: null };
    if ((s.calories ?? 0) < MIN_CALORIES) {
      // Partial food log: drop nutrition, but keep weight, sleep, HRV etc.
      skipped.lowCalories++;
      d = { ...d, calories: null, proteinG: null };
      const { date: _date, ...rest } = d;
      if (Object.values(rest).every((v) => v == null)) continue;
    }
    days.push(d);
  }

  console.log(`\ndate        kcal  protein  weightKg  sleepH  hrv  rHR  steps`);
  for (const d of days) {
    console.log(
      `${d.date}  ${fmt(d.calories).padStart(5)}  ${fmt(d.proteinG).padStart(7)}  ${fmt(d.bodyWeightKg, 1).padStart(8)}  ${fmt(d.sleepHours, 1).padStart(6)}  ${fmt(d.hrv).padStart(3)}  ${fmt(d.restingHr).padStart(3)}  ${opts.includeSteps ? fmt(d.steps) : 'omitted'}`,
    );
  }
  console.log(
    `\n${days.length} days to send. Skipped: ${skipped.future} future-dated, ${skipped.lowCalories} under ${MIN_CALORIES} kcal (nutrition dropped, other fields kept), ${skipped.outOfRange} outside --from/--to.`,
  );
  if (days.length === 0) return;

  const api = (opts.api || process.env.FITLOCAL_API_URL || DEFAULT_API).replace(/\/+$/, '');
  if (!opts.apply) {
    console.log(`Dry run: nothing sent. Re-run with --apply to POST to ${api}/health/sync-batch.`);
    return;
  }

  const key = process.env.FITLOCAL_API_KEY;
  if (!key && api.startsWith('https://')) die('FITLOCAL_API_KEY not set (repo .env or environment); a production API will reject the request.');

  let inserted = 0;
  let updated = 0;
  for (let i = 0; i < days.length; i += opts.chunk) {
    const chunk = days.slice(i, i + opts.chunk);
    const res = await fetch(`${api}/health/sync-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ snapshots: chunk }),
    });
    if (!res.ok) die(`Chunk starting ${chunk[0].date} failed: HTTP ${res.status} ${await res.text()}\n(${inserted} inserted, ${updated} updated before the failure; re-running is safe, rows upsert by date.)`);
    const body = (await res.json()) as { synced: Array<{ action: string }> };
    inserted += body.synced.filter((r) => r.action === 'inserted').length;
    updated += body.synced.filter((r) => r.action === 'updated').length;
    console.log(`Sent ${Math.min(i + opts.chunk, days.length)}/${days.length}`);
  }
  console.log(`Done: ${inserted} inserted, ${updated} updated.`);
}

main().catch((e) => die(`Import failed: ${e instanceof Error ? e.message : String(e)}`));
