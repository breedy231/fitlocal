import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { normalizeExName, fuzzyMatchExercise, loadMatchCandidates, matchForPdfImport } from './exercise-name-match.js';
import { createTestDb } from './test-helpers.js';

const ex = (id: number, name: string, workouts = 0) => ({ id, name, workouts });

describe('normalizeExName', () => {
  it('strips parentheticals', () => {
    expect(normalizeExName('Bench Press (Barbell)')).toBe('bench press');
    expect(normalizeExName('Bench Press (Barbell)')).toBe(normalizeExName('bench press'));
  });

  it('strips one leading equipment word', () => {
    expect(normalizeExName('Dumbbell Curl')).toBe('curl');
    expect(normalizeExName('Smith Machine Squat')).toBe('squat');
    expect(normalizeExName('EZ Bar Curl')).toBe('curl');
  });

  it('strips every leading prefix word, not just the first', () => {
    expect(normalizeExName('Flat Dumbbell Press')).toBe('press');
    expect(normalizeExName('Seated Cable Row')).toBe('row');
    expect(normalizeExName('Cable Row')).toBe('row');
    expect(normalizeExName('Smith Machine Seated Calf Raise')).toBe('calf raise');
    expect(normalizeExName('  Seated Cable Row ')).toBe('row');
    expect(normalizeExName('(Barbell) Seated Cable Row')).toBe('row');
  });

  it('strips equipment words after the first word', () => {
    expect(normalizeExName('Chest Press Machine')).toBe('chest press');
    expect(normalizeExName('Incline Dumbbell Press')).toBe('incline press');
  });

  it('singularizes the known plurals', () => {
    expect(normalizeExName('Squats')).toBe('squat');
    expect(normalizeExName('Lateral Raises')).toBe('lateral raise');
    expect(normalizeExName('Deadlifts')).toBe('deadlift');
    expect(normalizeExName('Bicep Curls')).toBe('bicep curl');
    expect(normalizeExName('Leg Extensions')).toBe('leg extension');
    expect(normalizeExName('Overhead Presses')).toBe('overhead press');
    expect(normalizeExName('Cable Rows')).toBe('row');
  });

  it('collapses whitespace and trims', () => {
    expect(normalizeExName('  Lat   Pulldown  ')).toBe('lat pulldown');
  });

  it('returns an empty string for empty or fully-stripped names', () => {
    expect(normalizeExName('')).toBe('');
    expect(normalizeExName('   ')).toBe('');
    expect(normalizeExName('(Barbell)')).toBe('');
  });
});

describe('fuzzyMatchExercise', () => {
  it('returns null for an empty or all-stripped name', () => {
    const all = [ex(1, 'Bench Press', 5)];
    expect(fuzzyMatchExercise('', all)).toBeNull();
    expect(fuzzyMatchExercise('   ', all)).toBeNull();
    expect(fuzzyMatchExercise('(Barbell)', all)).toBeNull();
  });

  it('returns null when there are no candidates', () => {
    expect(fuzzyMatchExercise('Bench Press', [])).toBeNull();
  });

  it('matches on normalized name', () => {
    const all = [ex(1, 'Bench Press'), ex(2, 'Squat')];
    expect(fuzzyMatchExercise('Barbell Bench Press', all)?.id).toBe(1);
    expect(fuzzyMatchExercise('Squats', all)?.id).toBe(2);
  });

  it('exact normalized match ties go to the exercise with more workouts', () => {
    const all = [ex(1, 'Bench Press', 2), ex(2, 'Barbell Bench Press', 10), ex(3, 'Bench Press (Barbell)', 4)];
    expect(fuzzyMatchExercise('bench press', all)?.id).toBe(2);
    expect(fuzzyMatchExercise('bench press', [...all].reverse())?.id).toBe(2);
  });

  it('an exact normalized match beats a better-trained fuzzy candidate', () => {
    const all = [ex(1, 'Bench Press', 0), ex(2, 'Bench Press Close Grip', 50)];
    expect(fuzzyMatchExercise('Bench Press', all)?.id).toBe(1);
  });

  it('does not mutate the candidate list order', () => {
    const all = [ex(1, 'Bench Press', 1), ex(2, 'Barbell Bench Press', 9)];
    fuzzyMatchExercise('bench press', all);
    expect(all.map(e => e.id)).toEqual([1, 2]);
  });

  describe('word-overlap fallback', () => {
    it('matches at a score above 0.5', () => {
      // [incline, chest, fly] vs [incline, fly]: 2/3
      const all = [ex(1, 'Incline Fly')];
      expect(fuzzyMatchExercise('Incline Chest Fly', all)?.id).toBe(1);
    });

    it('a single shared word between two multi-word names no longer links', () => {
      // [crossover, low] vs [crossover, pulley]: 1/2, but only one word shared
      const all = [ex(1, 'Crossover Pulley')];
      expect(fuzzyMatchExercise('Cable Crossover Low', all)).toBeNull();
    });

    it('a one-word name never fuzzy-links to a longer one (even at exactly 0.5)', () => {
      // [press] vs [leg, press]: 1/2, but a one-word name only links by exact match
      const all = [ex(1, 'Leg Press')];
      expect(fuzzyMatchExercise('Press', all)).toBeNull();
    });

    it('does not match below 0.5', () => {
      // [wide, grip, lat, pulldown] vs [wide, stance, leg, press]: 1/4
      const all = [ex(1, 'Wide Stance Leg Press', 99)];
      expect(fuzzyMatchExercise('Wide Grip Lat Pulldown', all)).toBeNull();
    });

    it('ignores words of 2 chars or fewer', () => {
      // Counted, "up" and "go" would give 2/3. Ignored: [rope] vs [row] = 0.
      const all = [ex(1, 'Up Go Row')];
      expect(fuzzyMatchExercise('Rope Up Go', all)).toBeNull();
    });

    it('returns null when every word is too short to score (0/0 is NaN)', () => {
      const all = [ex(1, 'Ab Up')];
      expect(fuzzyMatchExercise('Up Ab', all)).toBeNull();
    });

    it('a higher score beats more workouts', () => {
      // query [hammer, rope, curl]; B = 2/3 with 5 workouts, C = 3/4 with 0
      const all = [ex(2, 'Rope Hammer Pull', 5), ex(3, 'Hammer Rope Curl Plus', 0)];
      expect(fuzzyMatchExercise('Hammer Rope Curl', all)?.id).toBe(3);
    });

    it('equal scores go to the exercise with more workouts, regardless of list order', () => {
      const a = ex(1, 'Hammer Strap Curl', 1); // 2/3
      const b = ex(2, 'Rope Hammer Pull', 5); // 2/3
      expect(fuzzyMatchExercise('Hammer Rope Curl', [a, b])?.id).toBe(2);
      expect(fuzzyMatchExercise('Hammer Rope Curl', [b, a])?.id).toBe(2);
    });

    // Characterization only: the first-wins order is an artifact of the strict
    // `>` comparison, not a product requirement.
    it('equal scores and equal workouts keep the first candidate', () => {
      const a = ex(1, 'Hammer Strap Curl', 3);
      const b = ex(2, 'Rope Hammer Pull', 3);
      expect(fuzzyMatchExercise('Hammer Rope Curl', [a, b])?.id).toBe(1);
      expect(fuzzyMatchExercise('Hammer Rope Curl', [b, a])?.id).toBe(2);
    });
  });
});

describe('fuzzyMatchExercise two-shared-words rule (and one-word names only link exactly)', () => {
  // [query, candidate, expected id of the single candidate, or null]
  it.each<[string, string, boolean]>([
    ['Chest Press', 'Leg Press', false],
    ['Front Squat', 'Hack Squat', false],
    ['Hammer Curl', 'Leg Curl', false],
    ['Cable Crossover Low', 'Crossover Pulley', false],
    ['Upright Row', 'Seated Row', false], // 'Seated Row' normalizes to the one-word 'row'
    ['Dumbbell Curl', 'Hammer Curl', false], // 'Dumbbell Curl' normalizes to the one-word 'curl'
    ['Press', 'Leg Press', false],
    ['Leg Press', 'Press', false],
    ['Incline Press', 'Incline Bench Press', true],
    ['Incline Chest Fly', 'Incline Fly', true],
    ['Upright Row', 'Bent Over Row', false],
    ['Squats', 'Squat', true],
    ['Barbell Bench Press', 'Bench Press', true],
  ])('%s -> %s links: %s', (query, candidate, links) => {
    const result = fuzzyMatchExercise(query, [ex(1, candidate)]);
    expect(result?.id ?? null).toBe(links ? 1 : null);
  });

  it('leaves the exact normalized match untouched', () => {
    const leg = ex(1, 'Leg Press', 0);
    expect(fuzzyMatchExercise('Leg Press', [leg, ex(2, 'Chest Press', 50)])).toBe(leg);
  });

  it('still breaks ties among passing candidates by history, in either list order', () => {
    // both [hammer, rope, curl] vs 2 shared of 3
    const few = ex(1, 'Hammer Strap Curl', 1);
    const many = ex(2, 'Rope Hammer Pull', 5);
    expect(fuzzyMatchExercise('Hammer Rope Curl', [few, many])?.id).toBe(2);
    expect(fuzzyMatchExercise('Hammer Rope Curl', [many, few])?.id).toBe(2);
  });

  it('a rejected candidate does not block a valid one', () => {
    const leg = ex(1, 'Leg Press', 99);
    const incline = ex(2, 'Incline Chest Press', 0);
    expect(fuzzyMatchExercise('Chest Press', [leg, incline])).toBe(incline);
  });

  it('history never rescues a one-word overlap', () => {
    expect(fuzzyMatchExercise('Chest Press', [ex(1, 'Leg Press', 99)])).toBeNull();
  });
});

// Brendan's rule (2026-12-07): different lifts keep separate history even when
// their names overlap. No synonym table: Overhead Press and Military Press stay apart.
describe('fuzzyMatchExercise variants keep separate history', () => {
  it.each<[string, string[], string | null]>([
    ['Romanian Deadlift', ['Deadlift'], null],
    ['Deadlift', ['Romanian Deadlift'], null],
    ['Overhead Press', ['Military Press'], null],
    ['Military Press', ['Overhead Press'], null],
    ['Deadlift', ['Deadlift'], 'Deadlift'],
    ['Bench Press', ['Barbell Bench Press'], 'Barbell Bench Press'],
    ['Squat', ['Back Squat'], null],
    ['Dumbbell Curl', ['Curl'], 'Curl'], // equipment prefix strips: exact after normalizing
    ['Back Squat', ['Squat'], null],
    ['Romanian Deadlift', ['Deadlift', 'Romanian Deadlift'], 'Romanian Deadlift'],
  ])('%s with candidates %j links to %s', (query, candidates, expected) => {
    const all = candidates.map((name, i) => ex(i + 1, name, 10));
    expect(fuzzyMatchExercise(query, all)?.name ?? null).toBe(expected);
  });

  it('the PDF import rule inherits it: a variant is not linked to the plain lift', () => {
    expect(matchForPdfImport('Romanian Deadlift', [ex(1, 'Deadlift', 20)])).toBeNull();
  });
});

describe('loadMatchCandidates', () => {
  let ctx: ReturnType<typeof createTestDb>;
  beforeEach(() => { ctx = createTestDb(); });
  afterEach(() => ctx.cleanup());

  it('returns every exercise with its distinct workout count (0 when never logged)', () => {
    const bench = ctx.seedExercise('Bench Press');
    const squat = ctx.seedExercise('Squat');
    ctx.seedExercise('Never Done');
    const w1 = ctx.seedWorkout('2026-01-01');
    const w2 = ctx.seedWorkout('2026-01-03');
    ctx.seedWorkoutExercise(w1, bench);
    ctx.seedWorkoutExercise(w2, bench);
    ctx.seedWorkoutExercise(w2, squat);
    // Same exercise twice in one workout still counts as one workout.
    ctx.seedWorkoutExercise(w2, squat);

    const rows = loadMatchCandidates(ctx.db);
    const byName = Object.fromEntries(rows.map(r => [r.name, r.workouts]));
    expect(rows).toHaveLength(3);
    expect(byName).toEqual({ 'Bench Press': 2, Squat: 1, 'Never Done': 0 });
    expect(rows.find(r => r.name === 'Squat')?.id).toBe(squat);
  });
});

describe('normalizeExName plurals', () => {
  // Plurals are matched as suffixes on purpose: whole-word boundaries
  // (\bextensions\b) would stop "Hyperextensions" matching.
  it('singularizes inside a longer word', () => {
    expect(normalizeExName('Hyperextensions')).toBe('hyperextension');
    expect(normalizeExName('Back Extensions')).toBe('back extension');
  });

  it('singularizes a plural inside a hyphenated or slashed name (spec 42)', () => {
    expect(normalizeExName('Dumbbell Bench-Presses')).toBe('bench-press');
    expect(normalizeExName('Rows/Curls')).toBe('row/curl');
  });

  it('leaves a longer word that merely contains a plural alone (spec 42)', () => {
    expect(normalizeExName('Zrows Test')).toBe('zrows test');
    expect(normalizeExName('Medicine Ball Throws')).toBe('medicine ball throws'); // was 'throw' before spec 42
    expect(normalizeExName('Compresses')).toBe('compresses');
    expect(normalizeExName('Zcurls')).toBe('zcurls');
    expect(normalizeExName('Zsquats')).toBe('zsquats');
    expect(normalizeExName('Zraises')).toBe('zraises');
    expect(normalizeExName('Zdeadlifts')).toBe('zdeadlifts');
  });
});

describe('matchForPdfImport', () => {
  it('matches an exact name regardless of case when it has history', () => {
    const squat = ex(1, 'Squat', 4);
    expect(matchForPdfImport('sQuAt', [ex(2, 'Leg Press', 9), squat])).toBe(squat);
  });

  it('an exact name with history beats a normalized-equal exercise with more history', () => {
    const exact = ex(1, 'Barbell Bench Press', 3);
    const other = ex(2, 'Bench Press', 50);
    expect(matchForPdfImport('barbell bench press', [other, exact])).toBe(exact);
  });

  it('prefers the exact name with the most history when several differ only by case', () => {
    const few = ex(1, 'Squat', 1);
    const many = ex(2, 'squat', 7);
    expect(matchForPdfImport('SQUAT', [few, many])).toBe(many);
  });

  it('an exact name with no history loses to a fuzzy match that has history', () => {
    const exact = ex(1, 'Barbell Bench Press', 0);
    const fuzzy = ex(2, 'Bench Press', 5);
    expect(matchForPdfImport('Barbell Bench Press', [exact, fuzzy])).toBe(fuzzy);
  });

  it('an exact name with no history is kept when the fuzzy match also has none', () => {
    const exact = ex(1, 'Barbell Bench Press', 0);
    const fuzzy = ex(2, 'Bench Press', 0);
    expect(matchForPdfImport('Barbell Bench Press', [fuzzy, exact])).toBe(exact);
  });

  it('with no exact name, a fuzzy match with history is used', () => {
    const fuzzy = ex(2, 'Bench Press', 5);
    expect(matchForPdfImport('Barbell Bench Press', [ex(1, 'Squat', 3), fuzzy])).toBe(fuzzy);
  });

  it('with no exact name, a fuzzy match with no history is NOT linked (stricter than the JSON import)', () => {
    expect(matchForPdfImport('Barbell Bench Press', [ex(2, 'Bench Press', 0)])).toBeNull();
  });

  it('returns null for no match, an empty list, or an empty name', () => {
    expect(matchForPdfImport('Zottman Curl', [ex(1, 'Squat', 3)])).toBeNull();
    expect(matchForPdfImport('Squat', [])).toBeNull();
    expect(matchForPdfImport('', [ex(1, 'Squat', 3)])).toBeNull();
  });

  it('does not reorder the candidate array', () => {
    const list = [ex(1, 'Squat', 1), ex(2, 'squat', 9), ex(3, 'Bench Press', 2)];
    const before = list.map((c) => c.id);
    matchForPdfImport('squat', list);
    expect(list.map((c) => c.id)).toEqual(before);
  });
});

// Every "yes" row is a pair Brendan decided must link (spec 23). The Cable Row
// rows and Barbell Curl / Seated Dumbbell Curl need the repeated strip; the
// shoulder press, calf raise and rear delt rows already linked by word overlap.
describe('normalizeExName links same lift across stacked prefixes (spec 23)', () => {
  const cand = (id: number, name: string) => ({ id, name, workouts: 1 });
  const links = (a: string, b: string) => fuzzyMatchExercise(a, [cand(1, b)]) !== null;

  const yes: [string, string][] = [
    ['Seated Cable Row', 'Cable Row'],
    ['Cable Row', 'Seated Cable Row'],
    ['Standing Cable Row', 'Cable Row'],
    ['Barbell Curl', 'Seated Dumbbell Curl'],
    ['Barbell Shoulder Press', 'Standing Dumbbell Shoulder Press'],
    ['Dumbbell Shoulder Press', 'Standing Dumbbell Shoulder Press'],
    ['Machine Shoulder Press', 'Standing Dumbbell Shoulder Press'],
    ['Calf Raise', 'Seated Dumbbell Calf Raise'],
    ['Seated Calf Raise Machine', 'Seated Dumbbell Calf Raise'],
    ['Dumbbell Rear Delt Raise', 'Seated Dumbbell Rear Delt Raise'],
  ];
  const no: [string, string][] = [
    ['Seated Cable Row', 'Upright Row'],
    ['Dumbbell Curl', 'Hammer Curl'],
    ['Upright Row', 'Seated Row'],
    ['Romanian Deadlift', 'Deadlift'],
    ['Overhead Press', 'Military Press'],
  ];

  it.each(yes)('%s links to %s', (a, b) => {
    expect(links(a, b)).toBe(true);
  });
  it.each(no)('%s does not link to %s', (a, b) => {
    expect(links(a, b)).toBe(false);
  });
});
