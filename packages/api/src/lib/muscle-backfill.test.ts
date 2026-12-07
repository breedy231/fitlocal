import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_MUSCLES,
  buildMapping,
  classifyName,
  formatChange,
  isLoopback,
  normalizeMuscles,
  planBackfill,
  planRevert,
  resolveEntry,
  validateOverrides,
  type ApiExercise,
  type Mapping,
  type Overrides,
  type SeedExercise,
} from '../../../../scripts/muscle-backfill/lib.js';
import {
  loadNames,
  loadOverrides,
  loadSeed,
  renderMapping,
} from '../../../../scripts/muscle-backfill/build-mapping.js';

// The backfill tooling lives in scripts/muscle-backfill (it is a one-off ops
// tool, not app code). Its tests live here so `npm run test:run -w packages/api`
// and CI run them.

const SCRIPT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../scripts/muscle-backfill'
);
const VOCAB = new Set<string>(APP_MUSCLES);

const seed: SeedExercise[] = [
  {
    name: 'Barbell Bench Press',
    primaryMuscles: ['chest'],
    secondaryMuscles: ['triceps', 'shoulders'],
  },
  { name: 'Crunch', primaryMuscles: ['abs', 'core'], secondaryMuscles: [] },
  { name: 'Treadmill Run', primaryMuscles: [], secondaryMuscles: [] },
];
const noSeed = new Map<string, SeedExercise>();
const seedMap = new Map(seed.map((s) => [s.name, s]));

const ex = (
  id: number,
  name: string,
  primary: string[] | null = [],
  secondary: string[] | null = []
): ApiExercise => ({
  id,
  name,
  primaryMuscles: primary,
  secondaryMuscles: secondary,
});

describe('muscle backfill: vocabulary', () => {
  it('is exactly the ten muscles the generator and recovery grid use', () => {
    expect([...APP_MUSCLES]).toEqual([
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
    ]);
  });

  it('folds "abs" into "core", lowercases, de-duplicates and drops unknown muscles', () => {
    expect(normalizeMuscles(['Abs', 'core', 'CHEST', 'lats', 'forearms', 'chest'])).toEqual([
      'core',
      'chest',
    ]);
    expect(normalizeMuscles([])).toEqual([]);
  });
});

describe('muscle backfill: resolveEntry', () => {
  it('uses the name rule when nothing else knows the exercise, with exactly one primary', () => {
    expect(resolveEntry('Dumbbell Upright Row', noSeed, {})).toEqual({
      primary: 'shoulders',
      secondary: ['back'],
      source: 'rule',
    });
    expect(resolveEntry('Leg Extension', noSeed, {})).toEqual({
      primary: 'quads',
      secondary: [],
      source: 'rule',
    });
  });

  it('prefers the seed catalogue (exact name) over the rule, and takes its secondary muscles', () => {
    expect(resolveEntry('Barbell Bench Press', seedMap, {})).toEqual({
      primary: 'chest',
      secondary: ['triceps', 'shoulders'],
      source: 'seed',
    });
    // The seed tags core work ["abs","core"]: one primary, and "abs" never appears.
    expect(resolveEntry('Crunch', seedMap, {})).toEqual({
      primary: 'core',
      secondary: [],
      source: 'seed',
    });
  });

  it('overrides win over both the seed catalogue and the rule', () => {
    const overrides: Overrides = {
      'Barbell Bench Press': { primary: 'triceps', secondary: ['chest'], why: 'test' },
      'Leg Extension': { primary: 'glutes', why: 'test' },
    };
    expect(resolveEntry('Barbell Bench Press', seedMap, overrides)).toEqual({
      primary: 'triceps',
      secondary: ['chest'],
      source: 'hand',
    });
    // The rule alone says quads. (Deliberately not one of the rule's known
    // misfires: those get fixed in lib/recovery.ts and must not break this test.)
    expect(resolveEntry('Leg Extension', noSeed, {})?.primary).toBe('quads');
    expect(resolveEntry('Leg Extension', noSeed, overrides)).toEqual({
      primary: 'glutes',
      secondary: [],
      source: 'hand',
    });
  });

  it('a skip override forces "no entry" even when the rule matches', () => {
    expect(resolveEntry('Leg Extension', noSeed, {})?.primary).toBe('quads');
    expect(
      resolveEntry('Leg Extension', noSeed, { 'Leg Extension': { skip: true, why: 'test' } })
    ).toBeNull();
    expect(
      resolveEntry('Barbell Bench Press', seedMap, {
        'Barbell Bench Press': { skip: true, why: 'test' },
      })
    ).toBeNull();
  });

  it('cardio and mobility names produce no entry, even when the rule or seed would match', () => {
    // "Rowing" matches the back rule, "Foam Roll Glutes" the glutes rule.
    for (const name of [
      'Rowing',
      'Running - Treadmill',
      'Stair Stepper',
      'Cycling - Stationary',
      'Walking',
    ]) {
      expect(classifyName(name)).toBe('cardio');
      expect(resolveEntry(name, seedMap, {})).toBeNull();
    }
    for (const name of [
      'Foam Roll Glutes',
      "Child's Pose",
      'Standing Hip Flexor Stretch',
      'Cat Cow',
      'Bird Dog',
    ]) {
      expect(classifyName(name)).toBe('mobility');
      expect(resolveEntry(name, seedMap, {})).toBeNull();
    }
    expect(resolveEntry('Treadmill Run', seedMap, {})).toBeNull();
  });

  it('strength names nothing recognises produce no entry', () => {
    expect(classifyName('Burpee')).toBe('strength');
    expect(resolveEntry('Burpee', noSeed, {})).toBeNull();
  });

  it('ignores inherited object keys as exercise names', () => {
    expect(resolveEntry('constructor', noSeed, {})).toBeNull();
    expect(resolveEntry('toString', noSeed, {})).toBeNull();
  });
});

describe('muscle backfill: validateOverrides', () => {
  it('accepts a valid table', () => {
    expect(
      validateOverrides({
        'Sit Up': { primary: 'core', why: 'abs' },
        'Kettlebell Swing': { primary: 'glutes', secondary: ['hamstrings'], why: 'hinge' },
        'TRX Hip Throw': { skip: true, why: 'unsure' },
      })
    ).toEqual([]);
  });

  it('rejects muscles outside the vocabulary, "abs", duplicates, a missing why, and cardio/mobility names', () => {
    const problems = validateOverrides({
      A: { primary: 'lats', why: 'x' },
      B: { primary: 'abs', why: 'x' },
      C: { primary: 'chest', secondary: ['forearms'], why: 'x' },
      D: { primary: 'chest', secondary: ['chest'], why: 'x' },
      E: { primary: 'chest', secondary: ['back', 'back'], why: 'x' },
      F: { primary: 'chest', why: ' ' },
      Rowing: { primary: 'back', why: 'x' },
      'Hamstring Stretch': { skip: true, why: 'x' },
    });
    for (const name of ['A', 'B', 'C', 'D', 'E', 'F', 'Rowing', 'Hamstring Stretch']) {
      expect(
        problems.some((p) => p.startsWith(`${name}:`)),
        name
      ).toBe(true);
    }
  });

  it('buildMapping refuses an invalid table instead of writing a bad mapping', () => {
    expect(() => buildMapping(['Sit Up'], [], { 'Sit Up': { primary: 'abs', why: 'x' } })).toThrow(
      /invalid/
    );
  });
});

describe('muscle backfill: buildMapping', () => {
  it('maps a list of names, sorted, skipping cardio, mobility and unknown names', () => {
    const mapping = buildMapping(
      [
        'Sit Up',
        'Rowing',
        'Barbell Bench Press',
        'Burpee',
        'Leg Extension',
        "Child's Pose",
        'Leg Extension',
      ],
      seed,
      { 'Sit Up': { primary: 'core', why: 'abs' } }
    );
    expect(Object.keys(mapping)).toEqual(['Barbell Bench Press', 'Leg Extension', 'Sit Up']);
    expect(mapping['Sit Up'].source).toBe('hand');
    expect(mapping['Barbell Bench Press'].source).toBe('seed');
    expect(mapping['Leg Extension'].source).toBe('rule');
  });
});

describe('muscle backfill: the committed files', () => {
  const overrides = loadOverrides();
  const names = loadNames();
  const committed = JSON.parse(fs.readFileSync(path.join(SCRIPT_DIR, 'mapping.json'), 'utf8')) as {
    count: number;
    exercises: Mapping;
  };

  it('overrides.json is valid', () => {
    expect(validateOverrides(overrides)).toEqual([]);
  });

  it('every override names an exercise that is in names.json (catches typos)', () => {
    const known = new Set(names);
    expect(Object.keys(overrides).filter((n) => !known.has(n))).toEqual([]);
  });

  it('mapping.json is what build-mapping.ts generates from names.json, the seed catalogue and overrides.json', () => {
    // If this fails after editing overrides.json or the name rule in
    // lib/recovery.ts: run `npx tsx scripts/muscle-backfill/build-mapping.ts`,
    // review the diff, and commit mapping.json.
    const expected = renderMapping(names, loadSeed(), overrides);
    expect(fs.readFileSync(path.join(SCRIPT_DIR, 'mapping.json'), 'utf8')).toBe(expected);
  });

  it('every entry has exactly one primary muscle and only vocabulary muscles; primary is never repeated', () => {
    const entries = Object.entries(committed.exercises);
    expect(entries.length).toBe(committed.count);
    expect(entries.length).toBeGreaterThan(0);
    for (const [name, e] of entries) {
      expect(typeof e.primary, name).toBe('string');
      expect(VOCAB.has(e.primary), `${name}: ${e.primary}`).toBe(true);
      expect(Array.isArray(e.secondary), name).toBe(true);
      for (const m of e.secondary) expect(VOCAB.has(m), `${name}: ${m}`).toBe(true);
      expect(e.secondary.includes(e.primary), name).toBe(false);
      expect(new Set(e.secondary).size, name).toBe(e.secondary.length);
      expect(['rule', 'seed', 'hand']).toContain(e.source);
    }
  });

  it('no cardio or mobility name has an entry, and "abs" appears nowhere', () => {
    for (const name of Object.keys(committed.exercises))
      expect(classifyName(name), name).toBe('strength');
    expect(JSON.stringify(committed.exercises)).not.toMatch(/"abs"/);
  });

  it('every hand entry in the mapping comes from overrides.json, and skips have no entry', () => {
    for (const [name, o] of Object.entries(overrides)) {
      if (o.skip === true) expect(committed.exercises[name], name).toBeUndefined();
      else
        expect(committed.exercises[name], name).toMatchObject({
          primary: o.primary,
          source: 'hand',
        });
    }
    const hand = Object.entries(committed.exercises)
      .filter(([, e]) => e.source === 'hand')
      .map(([n]) => n);
    expect(hand.filter((n) => !Object.hasOwn(overrides, n))).toEqual([]);
  });
});

describe('muscle backfill: planBackfill', () => {
  const mapping: Mapping = {
    'Bench Press': { primary: 'chest', secondary: ['triceps'], source: 'seed' },
    'Sit Up': { primary: 'core', secondary: [], source: 'hand' },
    'Leg Extension': { primary: 'quads', secondary: [], source: 'rule' },
    'Calf Raise': { primary: 'calves', secondary: [], source: 'rule' },
  };

  it('fills only empty rows whose exact name is mapped, and reports the rest', () => {
    const plan = planBackfill(
      [
        ex(9, 'Leg Extension'),
        ex(1, 'Bench Press', null, null),
        ex(2, 'Sit Up'),
        ex(3, 'Calf Raise', ['calves']), // already tagged
        ex(4, 'Calf Raise Machine', [], ['glutes']), // secondary only still counts as tagged
        ex(5, 'Burpee'), // strength, unmapped
        ex(6, 'Rowing'), // cardio
        ex(7, 'Hamstring Stretch'), // mobility
        ex(8, 'bench press'), // name differs by case: not matched
      ],
      mapping
    );
    expect(plan.changes).toEqual([
      {
        id: 1,
        name: 'Bench Press',
        primaryMuscles: ['chest'],
        secondaryMuscles: ['triceps'],
        source: 'seed',
      },
      { id: 2, name: 'Sit Up', primaryMuscles: ['core'], secondaryMuscles: [], source: 'hand' },
      {
        id: 9,
        name: 'Leg Extension',
        primaryMuscles: ['quads'],
        secondaryMuscles: [],
        source: 'rule',
      },
    ]);
    expect(plan.bySource).toEqual({ rule: 1, seed: 1, hand: 1 });
    expect(plan.alreadyTagged.map((e) => e.id)).toEqual([3, 4]);
    expect(plan.strengthLeftEmpty.map((e) => e.id)).toEqual([5, 8]);
    expect(plan.cardioOrMobility.map((e) => e.id)).toEqual([6, 7]);
    for (const c of plan.changes) expect(c.primaryMuscles).toHaveLength(1);
  });

  it('is idempotent: planning again after the changes are applied changes nothing', () => {
    const before = [ex(1, 'Bench Press'), ex(2, 'Sit Up'), ex(5, 'Burpee')];
    const plan = planBackfill(before, mapping);
    const after = before.map((e) => {
      const c = plan.changes.find((x) => x.id === e.id);
      return c ? ex(e.id, e.name, c.primaryMuscles, c.secondaryMuscles) : e;
    });
    expect(planBackfill(after, mapping).changes).toEqual([]);
  });

  it('never plans a cardio/mobility row even if a mapping entry exists for it', () => {
    const plan = planBackfill([ex(1, 'Rowing')], {
      Rowing: { primary: 'back', secondary: [], source: 'rule' },
    });
    expect(plan.changes).toEqual([]);
  });

  it('formats a change line', () => {
    expect(
      formatChange({
        id: 12,
        name: 'Bench Press',
        primaryMuscles: ['chest'],
        secondaryMuscles: ['triceps', 'shoulders'],
        source: 'seed',
      })
    ).toBe('12 | Bench Press | [] → [chest] (+triceps, shoulders) | seed');
    expect(
      formatChange({
        id: 3,
        name: 'Sit Up',
        primaryMuscles: ['core'],
        secondaryMuscles: [],
        source: 'hand',
      })
    ).toBe('3 | Sit Up | [] → [core] | hand');
  });
});

describe('muscle backfill: planRevert', () => {
  const mapping: Mapping = {
    'Bench Press': { primary: 'chest', secondary: ['triceps'], source: 'seed' },
    'Sit Up': { primary: 'core', secondary: [], source: 'hand' },
  };
  const before = [
    ex(1, 'Bench Press'),
    ex(2, 'Sit Up', null, null),
    ex(3, 'Calf Raise', ['calves']),
    ex(4, 'Gone'),
  ];

  it('restores rows that still hold what the backfill wrote, and nothing else', () => {
    const current = [
      ex(1, 'Bench Press', ['chest'], ['triceps']), // our write → restore
      ex(2, 'Sit Up', ['core'], ['back']), // edited by hand afterwards → leave
      ex(3, 'Calf Raise', ['calves']), // untouched → nothing to do
      ex(5, 'New Exercise', ['back']), // created afterwards → not in the before-file
    ];
    const plan = planRevert(before, current, mapping);
    expect(plan.reverts).toEqual([
      {
        id: 1,
        name: 'Bench Press',
        current: { primaryMuscles: ['chest'], secondaryMuscles: ['triceps'] },
        restore: { primaryMuscles: [], secondaryMuscles: [] },
      },
    ]);
    expect(plan.editedSince.map((e) => e.id)).toEqual([2]);
    expect(plan.missing).toEqual([{ id: 4, name: 'Gone' }]);
  });

  it('is a no-op when nothing was applied', () => {
    expect(planRevert(before, before.slice(0, 3), mapping).reverts).toEqual([]);
  });

  it('apply then revert returns exactly to the before state', () => {
    const start = [ex(1, 'Bench Press'), ex(2, 'Sit Up'), ex(3, 'Calf Raise', ['calves'])];
    const plan = planBackfill(start, mapping);
    const applied = start.map((e) => {
      const c = plan.changes.find((x) => x.id === e.id);
      return c ? ex(e.id, e.name, c.primaryMuscles, c.secondaryMuscles) : e;
    });
    const revert = planRevert(start, applied, mapping);
    expect(revert.reverts.map((r) => r.id)).toEqual([1, 2]);
    const restored = applied.map((e) => {
      const r = revert.reverts.find((x) => x.id === e.id);
      return r ? ex(e.id, e.name, r.restore.primaryMuscles, r.restore.secondaryMuscles) : e;
    });
    expect(restored).toEqual(start);
  });
});

describe('muscle backfill: production guard', () => {
  it('only loopback hosts count as local', () => {
    expect(isLoopback('http://localhost:3055')).toBe(true);
    expect(isLoopback('http://127.0.0.1:3055')).toBe(true);
    expect(isLoopback('https://fitlocal-app.fly.dev/api')).toBe(false);
    expect(isLoopback('https://localhost.example.com/api')).toBe(false);
    expect(isLoopback('http://192.168.1.20:3001')).toBe(false);
  });
});
