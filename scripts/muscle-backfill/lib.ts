/**
 * Pure logic for the exercise muscle backfill (no I/O, no network).
 *
 * exercises.primary_muscles / secondary_muscles were never filled for the real
 * catalogue (every import path creates name-only rows). This module decides,
 * per exercise NAME, which muscles to write:
 *
 *   1. overrides.json  (hand table; wins over everything, can also force "leave empty")
 *   2. the demo seed catalogue (scripts/seed-data/exercises.json), exact name match
 *   3. the name rule the generator already uses (getMusclesForExercise in
 *      packages/api/src/lib/recovery.ts)
 *
 * Cardio and mobility names (CARDIO_PATTERN / MOBILITY_PATTERN) never get an entry.
 *
 * Output shape: exactly ONE primary muscle (deriveWorkoutType and the history
 * card read only primaryMuscles[0]) and the rest as secondary. Vocabulary is the
 * ten muscles the app's generator/recovery/reports use. "abs" is folded into "core".
 */

import { getMusclesForExercise } from '../../packages/api/src/lib/recovery.js';
import { CARDIO_PATTERN } from '../../packages/shared/src/cardio.js';
import { MOBILITY_PATTERN } from '../../packages/shared/src/mobility.js';

export const APP_MUSCLES = [
  'chest',
  'shoulders',
  'triceps',
  'back',
  'biceps',
  'quads',
  'hamstrings',
  'glutes',
  'calves',
  'core',
] as const;

export type AppMuscle = (typeof APP_MUSCLES)[number];
export type MappingSource = 'rule' | 'seed' | 'hand';

export interface MappingEntry {
  primary: AppMuscle;
  secondary: AppMuscle[];
  source: MappingSource;
}

export type Mapping = Record<string, MappingEntry>;

/** One hand-table row: either muscles, or `skip: true` to force "leave empty". */
export type Override =
  | { primary: string; secondary?: string[]; why: string; skip?: false }
  | { skip: true; why: string };

export type Overrides = Record<string, Override>;

export interface SeedExercise {
  name: string;
  primaryMuscles: string[];
  secondaryMuscles: string[];
}

export type NameClass = 'cardio' | 'mobility' | 'strength';

export function classifyName(name: string): NameClass {
  if (CARDIO_PATTERN.test(name)) return 'cardio';
  if (MOBILITY_PATTERN.test(name)) return 'mobility';
  return 'strength';
}

const isAppMuscle = (m: string): m is AppMuscle => (APP_MUSCLES as readonly string[]).includes(m);

/** Lowercase, fold "abs" into "core", drop anything outside the vocabulary, de-duplicate (order kept). */
export function normalizeMuscles(muscles: readonly string[]): AppMuscle[] {
  const out: AppMuscle[] = [];
  for (const raw of muscles) {
    if (typeof raw !== 'string') continue;
    const lower = raw.trim().toLowerCase();
    const m = lower === 'abs' ? 'core' : lower;
    if (isAppMuscle(m) && !out.includes(m)) out.push(m);
  }
  return out;
}

function entryFrom(muscles: AppMuscle[], extraSecondary: AppMuscle[], source: MappingSource): MappingEntry | null {
  if (muscles.length === 0) return null;
  const [primary, ...rest] = muscles;
  const secondary = normalizeMuscles([...rest, ...extraSecondary]).filter((m) => m !== primary);
  return { primary, secondary, source };
}

/** Problems that make overrides.json unusable. An empty list means it is valid. */
export function validateOverrides(overrides: Overrides): string[] {
  const problems: string[] = [];
  for (const [name, o] of Object.entries(overrides)) {
    if (!o || typeof o !== 'object') {
      problems.push(`${name}: not an object`);
      continue;
    }
    if (typeof o.why !== 'string' || o.why.trim() === '') problems.push(`${name}: missing "why"`);
    if (classifyName(name) !== 'strength') {
      problems.push(`${name}: is a ${classifyName(name)} name; cardio/mobility exercises are never tagged`);
    }
    if (o.skip === true) {
      if ('primary' in o || 'secondary' in o) problems.push(`${name}: "skip" cannot be combined with muscles`);
      continue;
    }
    if (typeof o.primary !== 'string' || !isAppMuscle(o.primary)) {
      problems.push(`${name}: primary "${String(o.primary)}" is not one of ${APP_MUSCLES.join(', ')}`);
    }
    const secondary = o.secondary ?? [];
    if (!Array.isArray(secondary)) {
      problems.push(`${name}: secondary must be an array`);
      continue;
    }
    for (const m of secondary) {
      if (typeof m !== 'string' || !isAppMuscle(m)) problems.push(`${name}: secondary "${String(m)}" is outside the vocabulary`);
      if (m === o.primary) problems.push(`${name}: "${m}" is both primary and secondary`);
    }
    if (new Set(secondary).size !== secondary.length) problems.push(`${name}: duplicate secondary muscle`);
  }
  return problems;
}

/**
 * The entry for one exercise name, or null when it should stay empty
 * (cardio, mobility, a `skip` override, or nothing knows the movement).
 */
export function resolveEntry(
  name: string,
  seedByName: ReadonlyMap<string, SeedExercise>,
  overrides: Overrides,
): MappingEntry | null {
  if (classifyName(name) !== 'strength') return null;

  const override = Object.hasOwn(overrides, name) ? overrides[name] : undefined;
  if (override) {
    if (override.skip === true) return null;
    return entryFrom(normalizeMuscles([override.primary]), normalizeMuscles(override.secondary ?? []), 'hand');
  }

  const seed = seedByName.get(name);
  if (seed) {
    const entry = entryFrom(normalizeMuscles(seed.primaryMuscles), normalizeMuscles(seed.secondaryMuscles), 'seed');
    if (entry) return entry;
  }

  return entryFrom(normalizeMuscles(getMusclesForExercise(name)), [], 'rule');
}

/** Mapping for a list of exercise names, keys sorted so the committed file diffs cleanly. */
export function buildMapping(names: readonly string[], seed: readonly SeedExercise[], overrides: Overrides): Mapping {
  const problems = validateOverrides(overrides);
  if (problems.length > 0) throw new Error(`overrides.json is invalid:\n  ${problems.join('\n  ')}`);

  const seedByName = new Map(seed.map((s) => [s.name, s]));
  const mapping: Mapping = {};
  for (const name of [...new Set(names)].sort((a, b) => a.localeCompare(b, 'en'))) {
    const entry = resolveEntry(name, seedByName, overrides);
    if (entry) mapping[name] = entry;
  }
  return mapping;
}

// ---------------------------------------------------------------------------
// Planning against the live exercise list (still pure: the caller does the I/O)
// ---------------------------------------------------------------------------

/** The fields of GET /exercises this tool reads. */
export interface ApiExercise {
  id: number;
  name: string;
  primaryMuscles: string[] | null;
  secondaryMuscles: string[] | null;
}

export interface PlannedChange {
  id: number;
  name: string;
  primaryMuscles: AppMuscle[];
  secondaryMuscles: AppMuscle[];
  source: MappingSource;
}

export interface Plan {
  changes: PlannedChange[];
  /** Rows that already have any muscle data: never touched. */
  alreadyTagged: ApiExercise[];
  /** Strength-named rows with no muscles and no mapping entry: stay empty. */
  strengthLeftEmpty: ApiExercise[];
  /** Cardio/mobility rows: stay empty on purpose. */
  cardioOrMobility: ApiExercise[];
  bySource: Record<MappingSource, number>;
}

const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((m): m is string => typeof m === 'string') : []);

export function hasMuscles(ex: Pick<ApiExercise, 'primaryMuscles' | 'secondaryMuscles'>): boolean {
  return listOf(ex.primaryMuscles).length > 0 || listOf(ex.secondaryMuscles).length > 0;
}

/** Only fills rows that are empty and whose exact name is in the mapping. */
export function planBackfill(exercises: readonly ApiExercise[], mapping: Mapping): Plan {
  const plan: Plan = {
    changes: [],
    alreadyTagged: [],
    strengthLeftEmpty: [],
    cardioOrMobility: [],
    bySource: { rule: 0, seed: 0, hand: 0 },
  };
  for (const ex of [...exercises].sort((a, b) => a.id - b.id)) {
    if (hasMuscles(ex)) {
      plan.alreadyTagged.push(ex);
      continue;
    }
    const cls = classifyName(ex.name);
    const entry = Object.hasOwn(mapping, ex.name) ? mapping[ex.name] : undefined;
    if (cls !== 'strength') {
      plan.cardioOrMobility.push(ex);
      continue;
    }
    if (!entry) {
      plan.strengthLeftEmpty.push(ex);
      continue;
    }
    plan.changes.push({
      id: ex.id,
      name: ex.name,
      primaryMuscles: [entry.primary],
      secondaryMuscles: [...entry.secondary],
      source: entry.source,
    });
    plan.bySource[entry.source]++;
  }
  return plan;
}

const sameList = (a: unknown, b: unknown): boolean => JSON.stringify(listOf(a)) === JSON.stringify(listOf(b));

export interface PlannedRevert {
  id: number;
  name: string;
  current: { primaryMuscles: string[]; secondaryMuscles: string[] };
  restore: { primaryMuscles: string[]; secondaryMuscles: string[] };
}

export interface RevertPlan {
  reverts: PlannedRevert[];
  /** Differs from the before-file but is NOT what the backfill writes: edited by hand since, so left alone. */
  editedSince: ApiExercise[];
  /** In the before-file but no longer on the server. */
  missing: { id: number; name: string }[];
}

/**
 * Puts back the before-file's muscles, but only on rows that still hold exactly
 * what the backfill would have written (so a later manual edit is never clobbered).
 */
export function planRevert(before: readonly ApiExercise[], current: readonly ApiExercise[], mapping: Mapping): RevertPlan {
  const currentById = new Map(current.map((e) => [e.id, e]));
  const plan: RevertPlan = { reverts: [], editedSince: [], missing: [] };
  for (const old of [...before].sort((a, b) => a.id - b.id)) {
    const now = currentById.get(old.id);
    if (!now) {
      plan.missing.push({ id: old.id, name: old.name });
      continue;
    }
    if (sameList(now.primaryMuscles, old.primaryMuscles) && sameList(now.secondaryMuscles, old.secondaryMuscles)) continue;

    const entry = Object.hasOwn(mapping, old.name) ? mapping[old.name] : undefined;
    const isOurWrite =
      !!entry && sameList(now.primaryMuscles, [entry.primary]) && sameList(now.secondaryMuscles, entry.secondary);
    if (!isOurWrite) {
      plan.editedSince.push(now);
      continue;
    }
    plan.reverts.push({
      id: old.id,
      name: old.name,
      current: { primaryMuscles: listOf(now.primaryMuscles), secondaryMuscles: listOf(now.secondaryMuscles) },
      restore: { primaryMuscles: listOf(old.primaryMuscles), secondaryMuscles: listOf(old.secondaryMuscles) },
    });
  }
  return plan;
}

/** `12 | Bench Press | [] → [chest] (+triceps, shoulders) | seed` */
export function formatChange(c: PlannedChange): string {
  const secondary = c.secondaryMuscles.length > 0 ? ` (+${c.secondaryMuscles.join(', ')})` : '';
  return `${c.id} | ${c.name} | [] → [${c.primaryMuscles.join(', ')}]${secondary} | ${c.source}`;
}

/** Loopback targets are throwaway dev/scratch servers; everything else needs --yes-production to write. */
export function isLoopback(baseUrl: string): boolean {
  const host = new URL(baseUrl).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}
