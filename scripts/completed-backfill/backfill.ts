#!/usr/bin/env tsx
/**
 * One-time backfill of sets.completed through the API. Run it BEFORE deploying
 * the "only completed sets count" filter (packages/api/src/lib/performed-sets.ts).
 *
 *   npx tsx scripts/completed-backfill/backfill.ts                        # DRY RUN (default): GET only, prints counts
 *   npx tsx scripts/completed-backfill/backfill.ts --performed 12,15      # dry run, owner-confirmed workouts included
 *   npx tsx scripts/completed-backfill/backfill.ts --apply                # write (loopback targets only)
 *   npx tsx scripts/completed-backfill/backfill.ts --apply --yes-production
 *   npx tsx scripts/completed-backfill/backfill.ts --revert <before.json>           # dry run of the undo
 *   npx tsx scripts/completed-backfill/backfill.ts --revert <before.json> --apply   # undo
 *
 * Target: FITLOCAL_API_BASE (default production, https://fitlocal-app.fly.dev/api;
 * a local dev server has NO /api prefix, e.g. http://localhost:3055). To try it on
 * a database file, start the API on a COPY of it:
 *   PORT=3055 DATABASE_PATH=/tmp/copy.db npm run dev:api
 *   FITLOCAL_API_BASE=http://localhost:3055 npx tsx scripts/completed-backfill/backfill.ts
 * Key: FITLOCAL_API_KEY from the environment or the repo's .env.
 *
 * What it does
 *   - GET /workouts (paged) and GET /workouts/:id for each, then applies the rule
 *     in lib.ts: unticked sets in workouts that predate the completed flag, or
 *     that were provably logged after the fact, become completed. Workouts where
 *     some sets are ticked are left as they are, except an unticked cardio set
 *     with a recorded duration or distance, which is ticked. Workouts with no ticked set and
 *     no proof either way are listed as AMBIGUOUS and left alone; pass their ids
 *     with --performed once the owner confirms they were really done.
 *   - It only ever turns completed 0 -> 1 (and --revert only 1 -> 0 for the sets
 *     it changed). Reps, weights and every other column are never touched.
 *   - Running it twice is a no-op the second time.
 *   - Output is ids, dates and counts only. No weights or reps are printed or saved.
 *
 * Safety for any write (--apply, with or without --revert)
 *   - A target that is not localhost needs --yes-production.
 *   - scripts/check-active-workout.sh must report no active workout.
 *   - --apply first saves the list of set ids it will change to
 *     db-backups/completed-before-<timestamp>.json (gitignored); --revert reads it.
 *   - PUT /sets/:id { completed } one set at a time per worker; the run stops on
 *     the first non-2xx response. Re-run to continue: finished sets are skipped.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { request, resolveApi, type Api } from '../muscle-backfill/api.js';
import { isLoopback } from '../muscle-backfill/lib.js';
import { CARDIO_PATTERN } from '../../packages/shared/src/cardio.js';
import {
  COMPLETED_FLAG_DATE,
  formatVerdictRow,
  parseBeforeFile,
  parseIdList,
  planBackfill,
  planRevert,
  type BackfillWorkout,
  type BeforeFile,
  type Verdict,
} from './lib.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(DIR, '..', '..');
const PAGE = 200;
const READ_WORKERS = 6;
const WRITE_WORKERS = 4;

interface Args {
  apply: boolean;
  yesProduction: boolean;
  revertFile: string | null;
  beforeDir: string;
  performedIds: number[];
}

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false, yesProduction: false, revertFile: null, beforeDir: path.join(REPO_ROOT, 'db-backups'), performedIds: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') args.apply = true;
    else if (a === '--dry-run') args.apply = false;
    else if (a === '--yes-production') args.yesProduction = true;
    else if (a === '--revert') {
      args.revertFile = argv[++i] ?? null;
      if (!args.revertFile) throw new Error('--revert needs the before-file path');
    } else if (a === '--before-dir') {
      const dir = argv[++i];
      if (!dir) throw new Error('--before-dir needs a directory');
      args.beforeDir = path.resolve(dir);
    } else if (a === '--performed') {
      const ids = argv[++i];
      if (!ids) throw new Error('--performed needs a comma-separated list of workout ids');
      args.performedIds = parseIdList(ids);
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  if (argv.includes('--dry-run') && argv.includes('--apply')) throw new Error('--dry-run and --apply together');
  if (args.revertFile && args.performedIds.length > 0) throw new Error('--performed has no meaning with --revert');
  return args;
}

/** Throws unless every precondition for writing to this target holds. */
function assertWriteAllowed(api: Api, args: Args): void {
  if (!isLoopback(api.base) && !args.yesProduction) {
    throw new Error(`REFUSED: ${api.base} is not a local server. Writing to it needs --yes-production.`);
  }
  if (!isLoopback(api.base) && !api.key) {
    throw new Error('REFUSED: FITLOCAL_API_KEY is not set (environment or .env).');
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

/** Run `task` over `items` with a fixed number of workers; rejects on the first failure. */
async function pool<T>(items: T[], workers: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  const run = async () => {
    while (!failed && next < items.length) {
      const item = items[next++];
      try {
        await task(item);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(workers, items.length) }, run));
}

interface ListRow {
  id: number;
  date: string;
  startedAt?: string | null;
}

/** Every workout with its sets' ids and completed flags. Nothing else is kept in memory. */
async function fetchWorkouts(api: Api): Promise<BackfillWorkout[]> {
  const rows = new Map<number, ListRow>();
  for (let offset = 0; ; offset += PAGE) {
    const res = await request(api, 'GET', `/workouts?limit=${PAGE}&offset=${offset}`);
    if (!res.ok) throw new Error(`GET /workouts returned ${res.status}`);
    if (!Array.isArray(res.body)) throw new Error('GET /workouts did not return a list');
    for (const r of res.body as ListRow[]) {
      if (typeof r?.id !== 'number' || typeof r?.date !== 'string') throw new Error('GET /workouts returned a row with no id/date');
      rows.set(r.id, r);
    }
    if (res.body.length < PAGE) break;
  }

  const out: BackfillWorkout[] = [];
  let done = 0;
  await pool([...rows.values()], READ_WORKERS, async (row) => {
    const res = await request(api, 'GET', `/workouts/${row.id}`);
    if (res.status === 404) return; // deleted while we were reading
    if (!res.ok) throw new Error(`GET /workouts/${row.id} returned ${res.status}`);
    const detail = res.body as {
      date: string;
      startedAt?: string | null;
      exercises?: {
        exercise?: { name?: string | null } | null;
        sets?: { id: number; completed?: boolean | null; durationSeconds?: number | null; distanceMeters?: number | null }[];
      }[];
    };
    const exercises = Array.isArray(detail.exercises) ? detail.exercises : [];
    out.push({
      id: row.id,
      date: detail.date,
      startedAt: detail.startedAt ?? null,
      exerciseCount: exercises.length,
      sets: exercises.flatMap((e) => {
        const cardio = CARDIO_PATTERN.test(e.exercise?.name ?? '');
        return (e.sets ?? []).map((s) => ({
          id: s.id,
          completed: !!s.completed,
          measuredCardio: cardio && ((s.durationSeconds ?? 0) > 0 || (s.distanceMeters ?? 0) > 0),
        }));
      }),
    });
    if (++done % 200 === 0) console.log(`  read ${done} of ${rows.size} workouts`);
  });
  return out;
}

async function putCompleted(api: Api, setId: number, completed: boolean): Promise<void> {
  const res = await request(api, 'PUT', `/sets/${setId}`, { completed });
  if (!res.ok) throw new Error(`PUT /sets/${setId} returned ${res.status}: ${JSON.stringify(res.body).slice(0, 200)}`);
}

async function writeAll(api: Api, setIds: number[], completed: boolean): Promise<void> {
  let written = 0;
  try {
    await pool(setIds, WRITE_WORKERS, async (id) => {
      await putCompleted(api, id, completed);
      if (++written % 1000 === 0) console.log(`  wrote ${written} of ${setIds.length}`);
    });
  } catch (err) {
    console.error(`\nSTOPPED after ${written} of ${setIds.length} sets: ${err instanceof Error ? err.message : String(err)}`);
    console.error('Re-run the same command to continue; sets already written are skipped.');
    process.exit(1);
  }
  console.log(`\nDone: wrote ${written} sets.`);
}

const LABEL: Record<Verdict, string> = {
  already_done: 'every set already ticked (untouched)',
  empty: 'no sets (untouched)',
  partial: 'some sets ticked: unticked ones stay unticked (except measured cardio)',
  pre_flag: `no ticks, dated before ${COMPLETED_FLAG_DATE} (flag did not exist): tick all`,
  back_dated: 'no ticks, logged after its own date (back-log): tick all',
  confirmed: 'confirmed by --performed: tick all',
  ambiguous: 'no ticks, no proof either way: LEFT ALONE, owner to decide',
};

async function runBackfill(api: Api, args: Args): Promise<void> {
  const workouts = await fetchWorkouts(api);
  const plan = planBackfill(workouts, args.performedIds);
  if (plan.unknownPerformedIds.length > 0) {
    throw new Error(`--performed ids not found on the server: ${plan.unknownPerformedIds.join(', ')}`);
  }

  console.log(`\nWorkouts: ${plan.totals.workouts}   Sets: ${plan.totals.sets}`);
  console.log(`Sets already completed:            ${plan.totals.setsAlreadyCompleted}`);
  console.log(`Sets that become completed = 1:    ${plan.totals.setsToComplete}`);
  console.log(`  of those, measured cardio sets in partly ticked workouts: ${plan.totals.measuredCardioInPartial}`);
  console.log(`Sets that stay completed = 0:      ${plan.totals.setsLeftUnticked}`);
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
  show('PARTIAL workouts (unticked sets stay not done)', 'partial');
  show('BACK-DATED workouts (ticked by the rule)', 'back_dated');
  show('CONFIRMED workouts (--performed)', 'confirmed');

  if (!args.apply) {
    console.log('\nDRY RUN: nothing was written. Re-run with --apply to write.');
    return;
  }
  if (plan.setIdsToComplete.length === 0) {
    console.log('\nNothing to write.');
    return;
  }

  assertWriteAllowed(api, args);

  fs.mkdirSync(args.beforeDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const beforeFile = path.join(args.beforeDir, `completed-before-${stamp}.json`);
  const before: BeforeFile = {
    kind: 'fitlocal-completed-backfill',
    createdAt: new Date().toISOString(),
    apiBase: api.base,
    flagDate: COMPLETED_FLAG_DATE,
    performedIds: args.performedIds,
    setIds: plan.setIdsToComplete,
  };
  fs.writeFileSync(beforeFile, JSON.stringify(before) + '\n');
  console.log(`\nSaved the ${before.setIds.length} set ids to change to ${beforeFile}`);
  console.log(`Undo with: npx tsx scripts/completed-backfill/backfill.ts --revert ${beforeFile} --apply\n`);

  await writeAll(api, plan.setIdsToComplete, true);
  console.log(`Before-file: ${beforeFile}`);
}

async function runRevert(api: Api, args: Args): Promise<void> {
  const before = parseBeforeFile(JSON.parse(fs.readFileSync(args.revertFile!, 'utf8')));
  const plan = planRevert(before, await fetchWorkouts(api));

  console.log(`\nBefore-file: ${before.setIds.length} sets, written ${before.createdAt} against ${before.apiBase}`);
  console.log(`Would set back to completed = 0:          ${plan.setIdsToUntick.length}`);
  console.log(`Already unticked again (left alone):      ${plan.alreadyUnticked.length}`);
  console.log(`In the before-file but gone from server:  ${plan.missing.length}`);

  if (!args.apply) {
    console.log('\nDRY RUN: nothing was written. Add --apply to restore.');
    return;
  }
  if (plan.setIdsToUntick.length === 0) {
    console.log('\nNothing to restore.');
    return;
  }
  assertWriteAllowed(api, args);
  await writeAll(api, plan.setIdsToUntick, false);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const api = resolveApi(REPO_ROOT);
  const mode = `${args.revertFile ? 'REVERT' : 'BACKFILL'} ${args.apply ? '(APPLY)' : '(dry run)'}`;
  console.log(`${mode} against ${api.base}`);
  if (args.revertFile) await runRevert(api, args);
  else await runBackfill(api, args);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
