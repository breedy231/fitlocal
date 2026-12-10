#!/usr/bin/env tsx
/**
 * One-time backfill of sets.completed through the API. Run it BEFORE deploying
 * the "only completed sets count" filter (packages/api/src/lib/performed-sets.ts).
 *
 *   FITLOCAL_API_BASE=http://localhost:3055 npx tsx scripts/completed-backfill/backfill.ts   # DRY RUN: GET only
 *   ... backfill.ts --performed 12,15            # dry run, workouts the owner confirms were fully done
 *   ... backfill.ts --performed-cardio 31,40     # dry run, workouts whose unticked CARDIO the owner confirms
 *   ... backfill.ts --apply                      # write (a loopback target)
 *   ... backfill.ts --resume <before.json> [--apply]   # finish an interrupted --apply, exactly its plan
 *   ... backfill.ts --revert <before.json> [--apply]   # undo
 *
 * Target
 *   FITLOCAL_API_BASE must be set. There is NO default target. A local dev
 *   server has no /api prefix (http://localhost:3055); production is
 *   https://fitlocal-app.fly.dev/api. To try it on a database file, start the
 *   API on a COPY of it:  PORT=3055 DATABASE_PATH=/tmp/copy.db npm run dev:api
 *   Any target that is not localhost needs --yes-production, dry run included.
 *   Writing to one also needs --confirm <n>, where n is the number of sets the
 *   dry run said it would write. Key: FITLOCAL_API_KEY (environment or .env).
 *
 * What it does
 *   - Reads every workout (GET /workouts paged, checked for repeats, then
 *     GET /workouts/:id) and applies the rule in lib.ts. It ticks unticked sets
 *     in workouts that predate the completed flag or were provably logged after
 *     the fact. Partly ticked workouts are left as they are. Workouts with no
 *     tick and no proof are listed as AMBIGUOUS; partly ticked workouts with
 *     unticked cardio are listed for review. Both are the owner's call
 *     (--performed, --performed-cardio).
 *   - It writes sets.completed only: 0 -> 1 (and --revert 1 -> 0 for the sets it
 *     changed). PUT /sets/:id is also the live log's heartbeat and, on a workout
 *     that was started live, moves that workout's ended_at to now. The tool
 *     therefore records each touched workout's started_at / ended_at, puts
 *     ended_at back after that workout's sets, and re-reads to verify
 *     (apply.ts). Sets are sent with ?heartbeat=0, which newer servers honour.
 *   - Running it twice is a no-op the second time.
 *   - Output is ids, dates and counts only. No weights or reps are printed or saved.
 *
 * Safety for any write
 *   - scripts/check-active-workout.sh must report no active workout.
 *   - --apply first saves db-backups/completed-before-<timestamp>.json
 *     (gitignored): every workout it will touch, its timestamps and set ids.
 *   - One request at a time, with a pause (--delay-ms, default 40) so a single
 *     small machine is not flooded. 429 and 5xx replies are retried with backoff.
 *   - It stops on the first failure. DO NOT just re-run --apply after a stop: a
 *     half-ticked workout would look "partly ticked" and its remaining sets
 *     would be left out. Use --resume <before-file>, which finishes exactly the
 *     recorded plan.
 *   - --resume and --revert refuse a before-file written against a different
 *     API base (--force-target overrides).
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { request, type Api, type ApiResponse } from '../muscle-backfill/api.js';
import { isLoopback } from '../muscle-backfill/lib.js';
import { applyChanges, BackfillStopped, checkListing, withRetry, type BackfillClient } from './apply.js';
import {
  COMPLETED_FLAG_DATE,
  beforeFileSetCount,
  formatCardioRow,
  formatVerdictRow,
  parseBeforeFile,
  parseIdList,
  planBackfill,
  planResume,
  planRevert,
  toBackfillWorkout,
  toBeforeFile,
  type ApiWorkoutDetail,
  type BackfillWorkout,
  type Verdict,
  type WorkoutChange,
} from './lib.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(DIR, '..', '..');
const PAGE = 200;

interface Args {
  apply: boolean;
  yesProduction: boolean;
  confirm: number | null;
  revertFile: string | null;
  resumeFile: string | null;
  forceTarget: boolean;
  beforeDir: string;
  performedIds: number[];
  performedCardioIds: number[];
  delayMs: number;
  readWorkers: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    apply: false, yesProduction: false, confirm: null, revertFile: null, resumeFile: null, forceTarget: false,
    beforeDir: path.join(REPO_ROOT, 'db-backups'), performedIds: [], performedCardioIds: [], delayMs: 40, readWorkers: 2,
  };
  const value = (i: number, what: string) => {
    const v = argv[i];
    if (v === undefined || v.startsWith('--')) throw new Error(what);
    return v;
  };
  const count = (raw: string, flag: string, min: number, max: number) => {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${flag} needs a whole number from ${min} to ${max}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') args.apply = true;
    else if (a === '--dry-run') args.apply = false;
    else if (a === '--yes-production') args.yesProduction = true;
    else if (a === '--force-target') args.forceTarget = true;
    else if (a === '--confirm') args.confirm = count(value(++i, '--confirm needs the number of sets to write'), '--confirm', 0, 10_000_000);
    else if (a === '--revert') args.revertFile = value(++i, '--revert needs the before-file path');
    else if (a === '--resume') args.resumeFile = value(++i, '--resume needs the before-file path');
    else if (a === '--before-dir') args.beforeDir = path.resolve(value(++i, '--before-dir needs a directory'));
    else if (a === '--performed') args.performedIds = parseIdList(value(++i, '--performed needs a comma-separated list of workout ids'));
    else if (a === '--performed-cardio') args.performedCardioIds = parseIdList(value(++i, '--performed-cardio needs a comma-separated list of workout ids'));
    else if (a === '--delay-ms') args.delayMs = count(value(++i, '--delay-ms needs a number'), '--delay-ms', 0, 10_000);
    else if (a === '--read-workers') args.readWorkers = count(value(++i, '--read-workers needs a number'), '--read-workers', 1, 8);
    else throw new Error(`unknown argument: ${a}`);
  }
  if (argv.includes('--dry-run') && argv.includes('--apply')) throw new Error('--dry-run and --apply together');
  if (args.revertFile && args.resumeFile) throw new Error('--revert and --resume together');
  if ((args.revertFile || args.resumeFile) && (args.performedIds.length > 0 || args.performedCardioIds.length > 0)) {
    throw new Error('--performed / --performed-cardio have no meaning with --revert or --resume: the before-file is the plan');
  }
  return args;
}

function keyFromEnvFile(): string | null {
  const envFile = path.join(REPO_ROOT, '.env');
  if (!fs.existsSync(envFile)) return null;
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?FITLOCAL_API_KEY\s*=\s*(.*)\s*$/.exec(line);
    if (m) return m[1].replace(/^(['"])(.*)\1$/, '$2') || null;
  }
  return null;
}

/** The target is never guessed: no FITLOCAL_API_BASE, no run. */
function resolveTarget(args: Args): Api {
  const raw = process.env.FITLOCAL_API_BASE;
  if (!raw) {
    throw new Error(
      'FITLOCAL_API_BASE is not set. This tool has no default target.\n' +
      '  local copy:  FITLOCAL_API_BASE=http://localhost:<port>\n' +
      '  production:  FITLOCAL_API_BASE=https://fitlocal-app.fly.dev/api  plus --yes-production',
    );
  }
  const api: Api = { base: raw.replace(/\/+$/, ''), key: process.env.FITLOCAL_API_KEY || keyFromEnvFile() };
  if (!isLoopback(api.base)) {
    if (!args.yesProduction) throw new Error(`REFUSED: ${api.base} is not a local server. Add --yes-production to use it (a dry run only reads).`);
    if (!api.key) throw new Error('REFUSED: FITLOCAL_API_KEY is not set (environment or .env).');
  }
  return api;
}

/** Throws unless every precondition for writing `setCount` sets to this target holds. */
function assertWriteAllowed(api: Api, args: Args, setCount: number): void {
  if (!isLoopback(api.base) && args.confirm !== setCount) {
    throw new Error(
      `REFUSED: writing to ${api.base} needs --confirm ${setCount} (the number of sets this run will write).` +
      (args.confirm === null ? '' : ` You passed --confirm ${args.confirm}; the plan has changed or the number is wrong.`),
    );
  }
  const guard = spawnSync('bash', [path.join(REPO_ROOT, 'scripts/check-active-workout.sh')], {
    env: { ...process.env, FITLOCAL_API_BASE: api.base, ...(api.key ? { FITLOCAL_API_KEY: api.key } : {}) },
    encoding: 'utf8',
  });
  const out = `${guard.stdout ?? ''}${guard.stderr ?? ''}`.trim();
  if (out) console.log(out);
  if (guard.status === 2) throw new Error('REFUSED: a workout is in progress. Try again when it is finished.');
  if (guard.status !== 0) throw new Error('REFUSED: could not confirm that no workout is in progress.');
}

const get = (api: Api, route: string): Promise<ApiResponse> => withRetry(() => request(api, 'GET', route));

function makeClient(api: Api): BackfillClient {
  return {
    getWorkout: async (id) => {
      const res = await get(api, `/workouts/${id}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`GET /workouts/${id} returned ${res.status}`);
      return toBackfillWorkout(id, res.body as ApiWorkoutDetail);
    },
    // ?heartbeat=0: ask the server not to treat this as live activity. Older
    // servers ignore it, which is why apply.ts still restores and verifies.
    putSet: (setId, completed) => request(api, 'PUT', `/sets/${setId}?heartbeat=0`, { completed }),
    putWorkoutEnd: (workoutId, startedAt, endedAt) => request(api, 'PUT', `/workouts/${workoutId}`, { startedAt, endedAt }),
  };
}

async function listPass(api: Api): Promise<number[][]> {
  const pages: number[][] = [];
  for (let offset = 0; ; offset += PAGE) {
    const res = await get(api, `/workouts?limit=${PAGE}&offset=${offset}`);
    if (!res.ok) throw new Error(`GET /workouts returned ${res.status}`);
    if (!Array.isArray(res.body)) throw new Error('GET /workouts did not return a list');
    const ids = (res.body as { id?: unknown }[]).map((r) => {
      if (typeof r?.id !== 'number') throw new Error('GET /workouts returned a row with no id');
      return r.id;
    });
    pages.push(ids);
    if (ids.length < PAGE) break;
  }
  return pages;
}

/** Every workout with its sets' ids and flags. Weights and reps are dropped on arrival. */
async function fetchWorkouts(api: Api, args: Args): Promise<BackfillWorkout[]> {
  const ids = checkListing(await listPass(api), await listPass(api));
  const client = makeClient(api);
  const out: BackfillWorkout[] = [];
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      const w = await client.getWorkout(id);
      if (!w) throw new Error(`Workout ${id} disappeared while reading. Nothing was done; run again.`);
      out.push(w);
      if (++done % 200 === 0) console.log(`  read ${done} of ${ids.length} workouts`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(args.readWorkers, ids.length) }, worker));
  if (out.length !== ids.length) throw new Error(`Read ${out.length} workouts but the list has ${ids.length}.`);
  return out;
}

async function write(api: Api, args: Args, changes: WorkoutChange[], completed: boolean, beforeFile: string): Promise<void> {
  const sets = changes.reduce((n, c) => n + c.setIds.length, 0);
  console.log(`\nWriting ${sets} sets in ${changes.length} workouts, one request at a time, ${args.delayMs} ms apart...`);
  try {
    const stats = await applyChanges(makeClient(api), changes, completed, {
      delayMs: args.delayMs,
      log: console.log,
      resumeHint: completed
        ? `To finish exactly this plan: npx tsx scripts/completed-backfill/backfill.ts --resume ${beforeFile} --apply\nDo NOT re-run a plain --apply: half-ticked workouts would be left half-ticked.`
        : `To continue the undo, run the same --revert command again.`,
    });
    console.log(`\nDone: wrote ${stats.setsWritten} sets in ${stats.workouts} workouts. ended_at put back on ${stats.endRestored} workout(s); every touched workout was re-read and verified.`);
  } catch (err) {
    if (err instanceof BackfillStopped) {
      console.error(`\nSTOPPED: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}

const LABEL: Record<Verdict, string> = {
  already_done: 'every set already ticked (untouched)',
  empty: 'no sets (untouched)',
  partial: 'some sets ticked by the lifter: unticked ones stay unticked',
  pre_flag: `no lifter ticks, dated before ${COMPLETED_FLAG_DATE} (flag did not exist): tick all`,
  back_dated: 'no lifter ticks, logged after its own date (back-log): tick all',
  confirmed: 'confirmed by --performed: tick all',
  ambiguous: 'no lifter ticks, no proof either way: LEFT ALONE, owner to decide',
};

async function runBackfill(api: Api, args: Args): Promise<void> {
  const workouts = await fetchWorkouts(api, args);
  const plan = planBackfill(workouts, { performedIds: args.performedIds, performedCardioIds: args.performedCardioIds });
  if (plan.unknownIds.length > 0) throw new Error(`--performed / --performed-cardio ids not found on the server: ${plan.unknownIds.join(', ')}`);
  const t = plan.totals;

  console.log(`\nWorkouts: ${t.workouts}   Sets: ${t.sets}`);
  console.log(`Sets already completed:            ${t.setsAlreadyCompleted}`);
  console.log(`Sets that become completed = 1:    ${t.setsToComplete}   (in ${plan.changes.length} workouts)`);
  if (t.cardioConfirmed > 0) console.log(`  of those, cardio confirmed with --performed-cardio: ${t.cardioConfirmed}`);
  console.log(`Sets that stay completed = 0:      ${t.setsLeftUnticked}`);
  console.log(`Touched workouts that were started live (ended_at is put back and verified): ${t.liveWorkoutsTouched}`);
  console.log(`  of those with no ended_at (null is put back):                              ${t.liveOpenEndedTouched}`);
  const appleOnly = plan.verdicts.filter((v) => v.tickedCount > 0 && v.tickedByLifter === 0 && v.verdict !== 'already_done').length;
  console.log(`Workouts whose only ticks came from Apple ingest (not treated as partly ticked): ${appleOnly}`);
  console.log('\nBy rule (workouts / unticked sets in them):');
  for (const v of Object.keys(LABEL) as Verdict[]) {
    const b = plan.byVerdict[v];
    console.log(`  ${String(b.workouts).padStart(5)} / ${String(b.untickedSets).padStart(6)}  ${LABEL[v]}`);
  }

  const show = (title: string, verdict: Verdict) => {
    const rows = plan.verdicts.filter((v) => v.verdict === verdict).sort((a, b) => a.date.localeCompare(b.date));
    console.log(`\n${title}: ${rows.length}`);
    for (const r of rows) console.log(`  ${formatVerdictRow(r)}`);
  };
  show('AMBIGUOUS workouts (left alone; pass ids to --performed if they were really done)', 'ambiguous');
  console.log(`\nPARTLY TICKED workouts with UNTICKED CARDIO (left alone; pass ids to --performed-cardio if the cardio was done): ${plan.cardioReview.length}`);
  for (const r of [...plan.cardioReview].sort((a, b) => a.date.localeCompare(b.date))) console.log(`  ${formatCardioRow(r)}`);
  show('PARTLY TICKED workouts (unticked sets stay not done)', 'partial');
  show('BACK-DATED workouts (ticked by the rule)', 'back_dated');
  show('CONFIRMED workouts (--performed)', 'confirmed');

  if (!args.apply) {
    console.log('\nDRY RUN: nothing was written.');
    if (t.setsToComplete > 0 && !isLoopback(api.base)) console.log(`To write: add --apply --confirm ${t.setsToComplete}`);
    return;
  }
  if (plan.changes.length === 0) {
    console.log('\nNothing to write.');
    return;
  }

  assertWriteAllowed(api, args, t.setsToComplete);

  fs.mkdirSync(args.beforeDir, { recursive: true });
  const createdAt = new Date().toISOString();
  const beforeFile = path.join(args.beforeDir, `completed-before-${createdAt.replace(/[:.]/g, '-')}.json`);
  const before = toBeforeFile(plan, { apiBase: api.base, createdAt, performedIds: args.performedIds, performedCardioIds: args.performedCardioIds });
  fs.writeFileSync(beforeFile, JSON.stringify(before) + '\n');
  console.log(`\nSaved the plan (${before.workouts.length} workouts, ${t.setsToComplete} set ids, their timestamps) to ${beforeFile}`);
  console.log(`If it stops: npx tsx scripts/completed-backfill/backfill.ts --resume ${beforeFile} --apply`);
  console.log(`Undo with:   npx tsx scripts/completed-backfill/backfill.ts --revert ${beforeFile} --apply`);

  await write(api, args, plan.changes, true, beforeFile);
  console.log(`Before-file: ${beforeFile}`);
}

function loadBeforeFile(api: Api, args: Args, file: string) {
  const before = parseBeforeFile(JSON.parse(fs.readFileSync(file, 'utf8')));
  console.log(`\nBefore-file: ${before.workouts.length} workouts, ${beforeFileSetCount(before)} sets, written ${before.createdAt} against ${before.apiBase}`);
  if (before.apiBase !== api.base && !args.forceTarget) {
    throw new Error(
      `REFUSED: this before-file was written against ${before.apiBase}, but the target is ${api.base}.\n` +
      'Set ids from one database mean nothing in another. Use --force-target only if this is the same database under another address.',
    );
  }
  return before;
}

async function runResume(api: Api, args: Args): Promise<void> {
  const before = loadBeforeFile(api, args, args.resumeFile!);
  const plan = planResume(before, await fetchWorkouts(api, args));
  const sets = plan.changes.reduce((n, c) => n + c.setIds.length, 0);
  console.log(`Recorded sets already ticked:                    ${plan.alreadyDone}`);
  console.log(`Recorded sets still to tick:                     ${sets}   (in ${plan.changes.filter((c) => c.setIds.length > 0).length} workouts)`);
  console.log(`Workouts whose ended_at must be put back only:   ${plan.changes.filter((c) => c.setIds.length === 0).length}`);
  console.log(`Recorded sets no longer on the server (skipped): ${plan.missingSetIds.length}`);
  if (!args.apply) {
    console.log('\nDRY RUN: nothing was written.');
    if (plan.changes.length > 0 && !isLoopback(api.base)) console.log(`To write: add --apply --confirm ${sets}`);
    return;
  }
  if (plan.changes.length === 0) {
    console.log('\nNothing left to do: the recorded plan is complete.');
    return;
  }
  assertWriteAllowed(api, args, sets);
  await write(api, args, plan.changes, true, args.resumeFile!);
}

async function runRevert(api: Api, args: Args): Promise<void> {
  const before = loadBeforeFile(api, args, args.revertFile!);
  const plan = planRevert(before, await fetchWorkouts(api, args));
  const sets = plan.changes.reduce((n, c) => n + c.setIds.length, 0);
  console.log(`Would set back to completed = 0:          ${sets}   (in ${plan.changes.length} workouts)`);
  console.log(`Already unticked again (left alone):      ${plan.alreadyUnticked.length}`);
  console.log(`In the before-file but gone from server:  ${plan.missingSetIds.length}`);
  if (!args.apply) {
    console.log('\nDRY RUN: nothing was written.');
    if (sets > 0 && !isLoopback(api.base)) console.log(`To write: add --apply --confirm ${sets}`);
    return;
  }
  if (plan.changes.length === 0) {
    console.log('\nNothing to restore.');
    return;
  }
  assertWriteAllowed(api, args, sets);
  await write(api, args, plan.changes, false, args.revertFile!);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const api = resolveTarget(args);
  const what = args.revertFile ? 'REVERT' : args.resumeFile ? 'RESUME' : 'BACKFILL';
  console.log(`${what} ${args.apply ? '(APPLY)' : '(dry run)'} against ${api.base}${isLoopback(api.base) ? '' : '   <-- NOT a local server'}`);
  if (args.revertFile) await runRevert(api, args);
  else if (args.resumeFile) await runResume(api, args);
  else await runBackfill(api, args);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
