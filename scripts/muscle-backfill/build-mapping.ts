#!/usr/bin/env tsx
/**
 * Generates scripts/muscle-backfill/mapping.json: exercise NAME → muscles.
 *
 *   npx tsx scripts/muscle-backfill/build-mapping.ts                  # offline: names.json → mapping.json
 *   npx tsx scripts/muscle-backfill/build-mapping.ts --refresh-names  # re-read names from GET /exercises first
 *   npx tsx scripts/muscle-backfill/build-mapping.ts --refresh-names --from file.json
 *                                                                     # ...or from a saved GET /exercises response
 *
 * names.json is the list of exercise names in the catalogue (names only, no
 * history). Sources for each name, first match wins (see lib.ts): overrides.json
 * (hand table), the demo seed catalogue, then the generator's name rule.
 * Re-run after editing overrides.json or after the name rule changes, and review
 * the diff before committing. A unit test fails when mapping.json is stale.
 *
 * --refresh-names only ever sends a GET. It reads FITLOCAL_API_BASE /
 * FITLOCAL_API_KEY the same way backfill.ts does.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchExercises, resolveApi } from './api.js';
import { APP_MUSCLES, buildMapping, classifyName, type Overrides, type SeedExercise } from './lib.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(DIR, '..', '..');
const MAPPING_PATH = path.join(DIR, 'mapping.json');
const NAMES_PATH = path.join(DIR, 'names.json');

export function loadOverrides(): Overrides {
  const raw = JSON.parse(fs.readFileSync(path.join(DIR, 'overrides.json'), 'utf8')) as { overrides: Overrides };
  return raw.overrides;
}

export function loadSeed(): SeedExercise[] {
  const raw = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'scripts/seed-data/exercises.json'), 'utf8')) as {
    exercises: SeedExercise[];
  };
  return raw.exercises;
}

export function loadNames(): string[] {
  return JSON.parse(fs.readFileSync(NAMES_PATH, 'utf8')) as string[];
}

/** The exact text of mapping.json for these inputs. */
export function renderMapping(names: readonly string[], seed: readonly SeedExercise[], overrides: Overrides): string {
  const mapping = buildMapping(names, seed, overrides);
  const payload = {
    generatedBy: 'scripts/muscle-backfill/build-mapping.ts (do not edit by hand; edit overrides.json and re-run)',
    vocabulary: APP_MUSCLES,
    count: Object.keys(mapping).length,
    exercises: mapping,
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--refresh-names')) {
    const fromIdx = args.indexOf('--from');
    let fetched: string[];
    if (fromIdx >= 0) {
      const file = args[fromIdx + 1];
      if (!file) throw new Error('--from needs a file path');
      fetched = (JSON.parse(fs.readFileSync(file, 'utf8')) as { name: string }[]).map((e) => e.name);
    } else {
      const api = resolveApi(REPO_ROOT);
      console.error(`Reading exercise names from ${api.base} (GET only)`);
      fetched = (await fetchExercises(api)).map((e) => e.name);
    }
    const sorted = [...new Set(fetched)].sort((a, b) => a.localeCompare(b, 'en'));
    fs.writeFileSync(NAMES_PATH, JSON.stringify(sorted, null, 2) + '\n');
    console.error(`Wrote ${NAMES_PATH} (${sorted.length} names)`);
  }

  const names = loadNames();
  const mapping = buildMapping(names, loadSeed(), loadOverrides());
  const bySource = { rule: 0, seed: 0, hand: 0 };
  for (const e of Object.values(mapping)) bySource[e.source]++;
  const strengthNames = names.filter((n) => classifyName(n) === 'strength');
  const unmapped = strengthNames.filter((n) => !Object.hasOwn(mapping, n));
  console.error(
    `${names.length} names: ${Object.keys(mapping).length} mapped (rule ${bySource.rule}, seed ${bySource.seed}, hand ${bySource.hand}), ` +
      `${unmapped.length} strength names left empty, ${names.length - strengthNames.length} cardio/mobility`,
  );

  fs.writeFileSync(MAPPING_PATH, renderMapping(names, loadSeed(), loadOverrides()));
  console.error(`Wrote ${MAPPING_PATH}`);
}

// Only run when executed directly (the test file imports loadOverrides / loadSeed).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
