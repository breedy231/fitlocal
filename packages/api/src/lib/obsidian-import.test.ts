import { describe, it, expect } from 'vitest';
import { parseObsidianWorkout } from 'fitlocal-shared';

describe('parseObsidianWorkout', () => {
  const block = `Legs Day - 2026-06-19
Back Squat
8 reps x 95 lbs
3 sets x 8 reps x 135 lbs
1 reps in reserve

Reverse Crunch
3 sets x 15 reps

Running - Treadmill
48 mins
4.45 mi`;

  const parsed = parseObsidianWorkout(block);

  it('extracts the date and notes from the title', () => {
    expect(parsed.date).toBe('2026-06-19');
    expect(parsed.notes).toBe('Legs Day - 2026-06-19');
  });

  it('treats a single "reps x lbs" line before the working line as a warmup set', () => {
    const squat = parsed.exercises.find((e) => e.name === 'Back Squat')!;
    expect(squat.sets[0]).toEqual({ reps: 8, weightLbs: 95, isWarmup: true });
  });

  it('expands "N sets x R reps x W lbs" into N working sets', () => {
    const squat = parsed.exercises.find((e) => e.name === 'Back Squat')!;
    const working = squat.sets.filter((s) => !s.isWarmup);
    expect(working).toHaveLength(3);
    expect(working.every((s) => s.reps === 8 && s.weightLbs === 135)).toBe(true);
  });

  it('applies RIR to ALL working sets, not just the first (regression)', () => {
    const squat = parsed.exercises.find((e) => e.name === 'Back Squat')!;
    const working = squat.sets.filter((s) => !s.isWarmup);
    expect(working.every((s) => s.rir === 1)).toBe(true);
    // warmup set must NOT get an RIR
    expect(squat.sets[0].rir).toBeUndefined();
  });

  it('parses bodyweight sets with no weight', () => {
    const crunch = parsed.exercises.find((e) => e.name === 'Reverse Crunch')!;
    expect(crunch.sets).toHaveLength(3);
    expect(crunch.sets.every((s) => s.reps === 15 && s.weightLbs === undefined)).toBe(true);
  });

  it('classifies cardio lines as one duration+distance set, not as new exercises (regression)', () => {
    const names = parsed.exercises.map((e) => e.name);
    expect(names).toEqual(['Back Squat', 'Reverse Crunch', 'Running - Treadmill']);
    const run = parsed.exercises.find((e) => e.name === 'Running - Treadmill')!;
    expect(run.sets).toEqual([{ durationMin: 48, distanceMi: 4.45 }]);
  });

  it('does not misread an exercise name containing "x" as a set', () => {
    const p = parseObsidianWorkout('Push\nHex Bar Deadlift\n3 sets x 5 reps x 225 lbs');
    expect(p.exercises[0].name).toBe('Hex Bar Deadlift');
    expect(p.exercises[0].sets).toHaveLength(3);
  });
});

// Edge cases pinned before the log-page split. "it.fails" marks a real bug that
// is recorded here and deliberately NOT fixed in this change.
describe('parseObsidianWorkout edge cases', () => {
  it('accepts the short "2 RIR" form', () => {
    const p = parseObsidianWorkout('Push 2026-01-02\nBench Press\n3 sets x 8 reps x 135 lbs\n2 RIR');
    expect(p.exercises[0].sets.map((s) => s.rir)).toEqual([2, 2, 2]);
  });

  it('accepts singular units, decimals, any letter case and CRLF line endings', () => {
    const p = parseObsidianWorkout('Push 2026-01-02\r\nBench Press\r\n1 set x 1 rep x 225.5 lb\r\nPull Up\r\n3 Sets X 8 Reps\r\n');
    expect(p.exercises).toEqual([
      { name: 'Bench Press', sets: [{ reps: 1, weightLbs: 225.5 }] },
      { name: 'Pull Up', sets: [{ reps: 8 }, { reps: 8 }, { reps: 8 }] },
    ]);
  });

  it('skips leading blank lines and returns a null date when the title has none', () => {
    const p = parseObsidianWorkout('\n\nPull Day\n\nPull Up\n3 sets x 8 reps\n');
    expect(p.date).toBeNull();
    expect(p.notes).toBe('Pull Day');
    expect(p.exercises.map((e) => e.name)).toEqual(['Pull Up']);
  });

  it('ignores a treadmill incline line instead of reading it as an exercise', () => {
    const p = parseObsidianWorkout('Legs 2026-01-02\nTreadmill\n1.0 incline\n48 mins');
    expect(p.exercises).toEqual([{ name: 'Treadmill', sets: [{ durationMin: 48 }] }]);
  });

  it('a set line before any exercise name lands on an "Unknown" exercise', () => {
    const p = parseObsidianWorkout('2026-01-02\n3 sets x 8 reps x 135 lbs');
    expect(p.exercises.map((e) => [e.name, e.sets.length])).toEqual([['Unknown', 3]]);
  });

  it('cardio lines never get an RIR', () => {
    const p = parseObsidianWorkout('Legs 2026-01-02\nTreadmill\n48 mins\n2 RIR');
    expect(p.exercises[0].sets).toEqual([{ durationMin: 48 }]);
  });

  it('two warm-up lines stay on one exercise', () => {
    const p = parseObsidianWorkout('Push 2026-01-02\nBench Press\n10 reps x 45 lbs\n8 reps x 95 lbs\n3 sets x 8 reps x 135 lbs');
    expect(p.exercises.map((e) => e.name)).toEqual(['Bench Press']);
    expect(p.exercises[0].sets).toHaveLength(5);
    expect(p.exercises[0].sets.map((s) => !!s.isWarmup)).toEqual([true, true, false, false, false]);
  });

  it('three warm-up lines stay on one exercise', () => {
    const p = parseObsidianWorkout('Push 2026-01-02\nBench Press\n10 reps x 45 lbs\n8 reps x 75 lbs\n5 reps x 95 lbs\n3 sets x 8 reps x 135 lbs');
    expect(p.exercises.map((e) => e.name)).toEqual(['Bench Press']);
    expect(p.exercises[0].sets.map((s) => s.weightLbs)).toEqual([45, 75, 95, 135, 135, 135]);
    expect(p.exercises[0].sets.filter((s) => s.isWarmup)).toHaveLength(3);
  });

  it('a single-set line after the working line is kept as a (non-warmup) set', () => {
    const p = parseObsidianWorkout('Push 2026-01-02\nBench Press\n3 sets x 8 reps x 135 lbs\n1 reps x 185 lbs');
    expect(p.exercises.map((e) => e.name)).toEqual(['Bench Press']);
    expect(p.exercises[0].sets).toHaveLength(4);
    expect(p.exercises[0].sets[3]).toEqual({ reps: 1, weightLbs: 185 });
  });

  it('warm-up + working + back-off on one exercise, RIR only on non-warmup sets', () => {
    const p = parseObsidianWorkout('Push 2026-01-02\nBench Press\n8 reps x 95 lbs\n3 sets x 5 reps x 185 lbs\n10 reps x 135 lbs\n2 RIR\nRow\n3 sets x 8 reps x 100 lbs');
    expect(p.exercises.map((e) => e.name)).toEqual(['Bench Press', 'Row']);
    expect(p.exercises[0].sets).toEqual([
      { reps: 8, weightLbs: 95, isWarmup: true },
      { reps: 5, weightLbs: 185, rir: 2 },
      { reps: 5, weightLbs: 185, rir: 2 },
      { reps: 5, weightLbs: 185, rir: 2 },
      { reps: 10, weightLbs: 135, rir: 2 },
    ]);
  });

  it('a single-set line before any exercise name lands on "Unknown"', () => {
    const p = parseObsidianWorkout('2026-01-02\n8 reps x 95 lbs');
    expect(p.exercises).toEqual([{ name: 'Unknown', sets: [{ reps: 8, weightLbs: 95, isWarmup: true }] }]);
  });
});

// Cardio merge rule: a duration-only line and a distance-only line that are
// adjacent under one exercise (either order) form ONE set. Two of the same
// kind, or a third line after a completed pair, start a new set.
describe('parseObsidianWorkout cardio merging', () => {
  const parse = (body: string) => parseObsidianWorkout(`Legs 2026-01-02\n${body}`).exercises;

  it('minutes then miles are one set', () => {
    expect(parse('Treadmill\n48 mins\n4.45 mi')).toEqual([
      { name: 'Treadmill', sets: [{ durationMin: 48, distanceMi: 4.45 }] },
    ]);
  });

  it('miles then minutes are one set', () => {
    expect(parse('Treadmill\n4.45 mi\n48 mins')).toEqual([
      { name: 'Treadmill', sets: [{ durationMin: 48, distanceMi: 4.45 }] },
    ]);
  });

  it('two cardio sessions in a row under one exercise stay separate', () => {
    expect(parse('Treadmill\n48 mins\n4.45 mi\n20 mins\n1.5 mi')[0].sets).toEqual([
      { durationMin: 48, distanceMi: 4.45 },
      { durationMin: 20, distanceMi: 1.5 },
    ]);
    // a third line after a completed pair always starts a new set
    expect(parse('Treadmill\n48 mins\n4.45 mi\n20 mins')[0].sets).toEqual([
      { durationMin: 48, distanceMi: 4.45 },
      { durationMin: 20 },
    ]);
    expect(parse('Treadmill\n4.45 mi\n48 mins\n3 mi')[0].sets).toEqual([
      { durationMin: 48, distanceMi: 4.45 },
      { distanceMi: 3 },
    ]);
  });

  it('two duration lines or two distance lines (intervals) stay separate', () => {
    expect(parse('Bike\n5 mins\n5 mins')[0].sets).toEqual([{ durationMin: 5 }, { durationMin: 5 }]);
    expect(parse('Run\n1 mi\n1 mi')[0].sets).toEqual([{ distanceMi: 1 }, { distanceMi: 1 }]);
  });

  it('an incline line between minutes and miles does not break the merge', () => {
    expect(parse('Treadmill\n1.0 incline\n48 mins\n4.45 mi')[0].sets).toEqual([
      { durationMin: 48, distanceMi: 4.45 },
    ]);
  });

  it('cardio followed by a new exercise name does not merge across exercises', () => {
    expect(parse('Treadmill\n48 mins\nBike\n4.45 mi')).toEqual([
      { name: 'Treadmill', sets: [{ durationMin: 48 }] },
      { name: 'Bike', sets: [{ distanceMi: 4.45 }] },
    ]);
    const after = parse('Treadmill\n48 mins\n4.45 mi\nBench Press\n3 sets x 8 reps x 135 lbs');
    expect(after.map((e) => e.name)).toEqual(['Treadmill', 'Bench Press']);
    expect(after[1].sets).toHaveLength(3);
  });
});

// Text that scripts/daily-briefing.py writes must import without creating junk
// exercises (each unknown name becomes a real exercise in the catalog).
describe('parseObsidianWorkout reads the lines FitLocal itself writes', () => {
  const parse = (body: string) => parseObsidianWorkout(`Push 2026-01-02\n${body}`).exercises;

  it('accepts an RIR range with a hyphen or en dash and uses the first number', () => {
    for (const line of ['1-2 reps in reserve', '1–2 reps in reserve', '1 - 2 RIR']) {
      expect(parse(`Bench Press\n3 sets x 8 reps x 135 lbs\n${line}`)).toEqual([
        { name: 'Bench Press', sets: [{ reps: 8, weightLbs: 135, rir: 1 }, { reps: 8, weightLbs: 135, rir: 1 }, { reps: 8, weightLbs: 135, rir: 1 }] },
      ]);
    }
  });

  it('ignores trailing text after the effort line', () => {
    const ex = parse(
      'Squat\n3 sets x 5 reps x 185 lbs\n3-4 reps in reserve (first time back on this lift)\n' +
        'Row\n3 sets x 8 reps x 100 lbs\n2-3 reps in reserve (rebuild, week 2 back)',
    );
    expect(ex.map((e) => e.name)).toEqual(['Squat', 'Row']);
    expect(ex[0].sets.map((s) => s.rir)).toEqual([3, 3, 3]);
    expect(ex[1].sets.map((s) => s.rir)).toEqual([2, 2, 2]);
  });

  it('reads M:SS alone on a line as M + SS/60 minutes', () => {
    expect(parse('Treadmill\n12:30')).toEqual([{ name: 'Treadmill', sets: [{ durationMin: 12.5 }] }]);
  });

  it('an M:SS line joins a distance-only set like a "mins" line does', () => {
    expect(parse('Treadmill\n1.5 mi\n12:30')[0].sets).toEqual([{ durationMin: 12.5, distanceMi: 1.5 }]);
    expect(parse('Treadmill\n12:30\n1.5 mi')[0].sets).toEqual([{ durationMin: 12.5, distanceMi: 1.5 }]);
  });

  it('accepts a negative weight (assisted machine) in the working and single-set lines', () => {
    expect(parse('Assisted Pull Up\n8 reps x -70 lbs\n3 sets x 8 reps x -50 lbs\n2 RIR')).toEqual([
      {
        name: 'Assisted Pull Up',
        sets: [
          { reps: 8, weightLbs: -70, isWarmup: true },
          { reps: 8, weightLbs: -50, rir: 2 },
          { reps: 8, weightLbs: -50, rir: 2 },
          { reps: 8, weightLbs: -50, rir: 2 },
        ],
      },
    ]);
  });

  it('reads "N reps" alone on a line as one set with no weight', () => {
    expect(parse('Push Up\n12 reps')).toEqual([{ name: 'Push Up', sets: [{ reps: 12 }] }]);
  });

  it('ignores a line that is only "?" (unknown duration)', () => {
    expect(parse('Treadmill\n?\nBike\n20 mins')).toEqual([
      { name: 'Treadmill', sets: [] },
      { name: 'Bike', sets: [{ durationMin: 20 }] },
    ]);
  });

  it('still treats names with digits, colons or dashes inside other words as exercises', () => {
    expect(parse('Test 90-90 Hold\n3 sets x 5 reps').map((e) => e.name)).toEqual(['Test 90-90 Hold']);
    expect(parse('Zone 2: Bike\nWeek 1-2 Prep').map((e) => e.name)).toEqual(['Zone 2: Bike', 'Week 1-2 Prep']);
    expect(parse('Bench Press\n12:75').map((e) => e.name)).toEqual(['Bench Press', '12:75']);
  });
});
