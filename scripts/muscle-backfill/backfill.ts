#!/usr/bin/env tsx
/**
 * Backfill exercises.primary_muscles / secondary_muscles through the API.
 *
 *   npx tsx scripts/muscle-backfill/backfill.ts                       # DRY RUN (default): GET only, prints the diff
 *   npx tsx scripts/muscle-backfill/backfill.ts --apply               # write (loopback targets only)
 *   npx tsx scripts/muscle-backfill/backfill.ts --apply --yes-production
 *   npx tsx scripts/muscle-backfill/backfill.ts --revert <before.json>            # dry run of the undo
 *   npx tsx scripts/muscle-backfill/backfill.ts --revert <before.json> --apply    # undo
 *
 * Target: FITLOCAL_API_BASE (default production, https://fitlocal-app.fly.dev/api;
 * a local dev server has NO /api prefix, e.g. http://localhost:3055).
 * Key: FITLOCAL_API_KEY from the environment or the repo's .env.
 *
 * What it does
 *   - GET /exercises, then for every row with NO muscles whose exact name is in
 *     mapping.json: plan `primaryMuscles: [one]`, `secondaryMuscles: [...]`.
 *   - Rows that already have muscles are never touched. Names not in the mapping
 *     are skipped. movementType and every other column are left alone.
 *   - Running it twice is a no-op the second time.
 *
 * Safety for any write (--apply, with or without --revert)
 *   - A target that is not localhost needs --yes-production.
 *   - scripts/check-active-workout.sh must report no active workout.
 *   - --apply first saves the full GET /exercises response to
 *     db-backups/exercises-before-<timestamp>.json (gitignored); that file is
 *     what --revert reads.
 *   - One PUT /exercises/:id at a time; each row is re-read first and skipped if
 *     it changed since the plan; the run stops on the first non-2xx response.
 *   - --revert only restores rows that still hold exactly what the backfill
 *     wrote, so a manual edit made afterwards is never overwritten.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchExercisesRaw, request, resolveApi, toApiExercises, type Api } from './api.js';
import {
  formatChange,
  hasMuscles,
  isLoopback,
  planBackfill,
  planRevert,
  type ApiExercise,
  type Mapping,
} from './lib.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(DIR, '..', '..');

interface Args {
  apply: boolean;
  yesProduction: boolean;
  revertFile: string | null;
  beforeDir: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false, yesProduction: false, revertFile: null, beforeDir: path.join(REPO_ROOT, 'db-backups') };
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
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  if (argv.includes('--dry-run') && argv.includes('--apply')) throw new Error('--dry-run and --apply together');
  return args;
}

function loadMapping(): Mapping {
  const raw = JSON.parse(fs.readFileSync(path.join(DIR, 'mapping.json'), 'utf8')) as { exercises: Mapping };
  return raw.exercises;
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

const list = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);

/** Re-reads one row right before writing it. */
async function fetchOne(api: Api, id: number): Promise<ApiExercise> {
  const res = await request(api, 'GET', `/exercises/${id}`);
  if (!res.ok) throw new Error(`GET /exercises/${id} returned ${res.status}`);
  return toApiExercises([res.body])[0];
}

async function put(api: Api, id: number, primaryMuscles: string[], secondaryMuscles: string[]): Promise<void> {
  const res = await request(api, 'PUT', `/exercises/${id}`, { primaryMuscles, secondaryMuscles });
  if (!res.ok) {
    throw new Error(`PUT /exercises/${id} returned ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);
  }
}

async function runBackfill(api: Api, args: Args, mapping: Mapping): Promise<void> {
  const raw = await fetchExercisesRaw(api);
  const plan = planBackfill(toApiExercises(raw), mapping);

  console.log('id | name | before → after (+secondary) | source');
  for (const c of plan.changes) console.log(formatChange(c));

  console.log('');
  console.log(`Exercises on the server: ${raw.length}`);
  console.log(
    `Would change: ${plan.changes.length} (rule ${plan.bySource.rule}, seed ${plan.bySource.seed}, hand ${plan.bySource.hand})`,
  );
  console.log(`Already have muscles (untouched): ${plan.alreadyTagged.length}`);
  console.log(`Cardio / mobility (left empty on purpose): ${plan.cardioOrMobility.length}`);
  console.log(`Strength exercises left empty (not in the mapping): ${plan.strengthLeftEmpty.length}`);
  for (const ex of plan.strengthLeftEmpty) console.log(`  ${ex.id} | ${ex.name}`);

  if (!args.apply) {
    console.log('\nDRY RUN: nothing was written. Re-run with --apply to write.');
    return;
  }
  if (plan.changes.length === 0) {
    console.log('\nNothing to write.');
    return;
  }

  assertWriteAllowed(api, args);

  fs.mkdirSync(args.beforeDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const beforeFile = path.join(args.beforeDir, `exercises-before-${stamp}.json`);
  fs.writeFileSync(beforeFile, JSON.stringify(raw, null, 2) + '\n');
  console.log(`\nSaved the full GET /exercises response to ${beforeFile}`);
  console.log(`Undo with: npx tsx scripts/muscle-backfill/backfill.ts --revert ${beforeFile} --apply\n`);

  let written = 0;
  let skipped = 0;
  for (const c of plan.changes) {
    try {
      const now = await fetchOne(api, c.id);
      if (now.name !== c.name || hasMuscles(now)) {
        console.log(`SKIP ${c.id} | ${c.name}: changed since the plan was made`);
        skipped++;
        continue;
      }
      await put(api, c.id, c.primaryMuscles, c.secondaryMuscles);
      written++;
      console.log(`OK   ${formatChange(c)}`);
    } catch (err) {
      console.error(`\nSTOPPED at exercise ${c.id} (${c.name}): ${err instanceof Error ? err.message : String(err)}`);
      console.error(`Wrote ${written} of ${plan.changes.length} before stopping. Before-file: ${beforeFile}`);
      process.exit(1);
    }
  }
  console.log(`\nDone: wrote ${written}, skipped ${skipped}. Before-file: ${beforeFile}`);
}

async function runRevert(api: Api, args: Args, mapping: Mapping): Promise<void> {
  const before = toApiExercises(JSON.parse(fs.readFileSync(args.revertFile!, 'utf8')));
  const plan = planRevert(before, toApiExercises(await fetchExercisesRaw(api)), mapping);

  console.log('id | name | current → restored');
  for (const r of plan.reverts) {
    const cur = `[${r.current.primaryMuscles.join(', ')}] (+${r.current.secondaryMuscles.join(', ')})`;
    const old = `[${r.restore.primaryMuscles.join(', ')}] (+${r.restore.secondaryMuscles.join(', ')})`;
    console.log(`${r.id} | ${r.name} | ${cur} → ${old}`);
  }
  console.log('');
  console.log(`Would restore: ${plan.reverts.length}`);
  console.log(`Edited since the backfill (left alone): ${plan.editedSince.length}`);
  for (const ex of plan.editedSince) {
    console.log(`  ${ex.id} | ${ex.name} | [${list(ex.primaryMuscles).join(', ')}] (+${list(ex.secondaryMuscles).join(', ')})`);
  }
  console.log(`In the before-file but gone from the server: ${plan.missing.length}`);
  for (const m of plan.missing) console.log(`  ${m.id} | ${m.name}`);

  if (!args.apply) {
    console.log('\nDRY RUN: nothing was written. Add --apply to restore.');
    return;
  }
  if (plan.reverts.length === 0) {
    console.log('\nNothing to restore.');
    return;
  }

  assertWriteAllowed(api, args);

  let written = 0;
  for (const r of plan.reverts) {
    try {
      await put(api, r.id, r.restore.primaryMuscles, r.restore.secondaryMuscles);
      written++;
      console.log(`OK   ${r.id} | ${r.name}`);
    } catch (err) {
      console.error(`\nSTOPPED at exercise ${r.id} (${r.name}): ${err instanceof Error ? err.message : String(err)}`);
      console.error(`Restored ${written} of ${plan.reverts.length} before stopping. Re-run to continue.`);
      process.exit(1);
    }
  }
  console.log(`\nDone: restored ${written}.`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const api = resolveApi(REPO_ROOT);
  const mapping = loadMapping();
  const mode = `${args.revertFile ? 'REVERT' : 'BACKFILL'} ${args.apply ? '(APPLY)' : '(dry run)'}`;
  console.log(`${mode} against ${api.base}\n`);
  if (args.revertFile) await runRevert(api, args, mapping);
  else await runBackfill(api, args, mapping);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
