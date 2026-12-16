import { describe, it, expect } from 'vitest';
import { parseMASPdf, parseMASText } from './pdf-parser.js';

// Hand-written text shaped like `pdftotext program.pdf -` output of a Muscle
// and Strength program (one cell per line; tables first, day labels at the
// bottom). Exercise names are invented. parseMASPdf shells out to pdftotext,
// which is not available in tests, so everything goes through parseMASText.

const HEADER = `Store
Workouts
Iron Forge Upper Lower Split
A four day plan for building size and strength over two months.
Link to Workout: https://example.com/iron-forge
Main Goal: Build Muscle
Days Per Week: 4
Program Duration: 8 Weeks`;

const TABLE_HEAD = ['Exercise', 'Sets', 'Reps', 'Rest'].join('\n');

describe('parseMASPdf', () => {
  it('is still exported', () => {
    expect(typeof parseMASPdf).toBe('function');
    const _typeCheck: (b: Buffer) => ReturnType<typeof parseMASText> = parseMASPdf;
    void _typeCheck;
  });
});

describe('parseMASText: metadata', () => {
  it('reads source, days per week and duration', () => {
    const p = parseMASText(HEADER);
    expect(p.source).toBe('https://example.com/iron-forge');
    expect(p.daysPerWeek).toBe(4);
    expect(p.durationWeeks).toBe(8);
  });

  it('uses the first non-boilerplate line over 5 chars as the title, and the next line as description when over 20 chars', () => {
    const p = parseMASText(HEADER);
    expect(p.name).toBe('Iron Forge Upper Lower Split');
    expect(p.description).toBe('A four day plan for building size and strength over two months.');
  });

  it('leaves the description null when the next line is 20 chars or fewer', () => {
    const p = parseMASText('Workouts\nIron Forge Upper Lower Split\nShort blurb here.\nDays Per Week: 3');
    expect(p.name).toBe('Iron Forge Upper Lower Split');
    expect(p.description).toBeNull();
  });

  it('ignores lines of 5 characters or fewer when picking the title', () => {
    expect(parseMASText('Store\nLift\nIron Forge Upper Lower Split').name).toBe('Iron Forge Upper Lower Split');
  });

  it('skips site boilerplate and muscleandstrength.com lines when picking the title', () => {
    const p = parseMASText('Store\nwww.muscleandstrength.com/workouts\nTHE TOOLS\nAuthor: Someone\nBig Arm Builder\n');
    expect(p.name).toBe('Big Arm Builder');
  });

  it('gives nulls and no days for text with no metadata or tables', () => {
    const p = parseMASText('');
    expect(p).toEqual({ name: '', description: null, daysPerWeek: null, durationWeeks: null, source: null, days: [] });
  });
});

describe('parseMASText: exercise rows', () => {
  const parseOne = (rows: string) => parseMASText(`${TABLE_HEAD}\n${rows}`).days[0]?.exercises ?? [];

  it('reads name / sets / reps / rest', () => {
    expect(parseOne('Zebra Press\n4\n12\n90 sec')).toEqual([
      { name: 'Zebra Press', sets: 4, reps: '12', restSeconds: 90, notes: null },
    ]);
  });

  it('keeps a hyphen-or-en-dash rep range as written', () => {
    const ex = parseOne('Zebra Press\n4\n8 - 10\n90 sec\nOtter Row\n3\n8–10\n90 sec');
    expect(ex.map((e) => e.reps)).toEqual(['8 - 10', '8–10']);
  });

  it('reads AMRAP reps', () => {
    expect(parseOne('Cable Curl\n3\nAMRAP\n60 sec')[0]).toMatchObject({ sets: 3, reps: 'AMRAP', restSeconds: 60 });
  });

  it('reads a duration as the reps, with the next value as rest', () => {
    expect(parseOne('Plank Hold\n2\n60 sec\n45 sec')[0]).toMatchObject({ sets: 2, reps: '60 sec', restSeconds: 45 });
  });

  it('takes the last number of a rest range', () => {
    expect(parseOne('Cable Curl\n3\n12\n60-90 sec')[0].restSeconds).toBe(90);
  });

  it('gives null rest for N/A, and does not swallow the next row', () => {
    const ex = parseOne('Zebra Press\n4\n12\nN/A\nOtter Row\n3\n10\n60 sec');
    expect(ex).toHaveLength(2);
    expect(ex[0]).toMatchObject({ name: 'Zebra Press', restSeconds: null });
    expect(ex[1]).toMatchObject({ name: 'Otter Row', restSeconds: 60 });
  });

  it('gives null rest when the row has none', () => {
    expect(parseOne('Zebra Press\n4\n12')[0].restSeconds).toBeNull();
  });

  it.each([
    ['2 min', 120],
    ['2 mins', 120],
    ['1 minute', 60],
    ['2 minutes', 120],
    ['2 Min', 120],
    ['2min', 120],
    ['1-2 min', 120],
    ['1.5 min', 90],
    ['2.5 minutes', 150],
    ['60 sec', 60],
    ['60 secs', 60],
    ['45 second', 45],
    ['90 seconds', 90],
    ['60-90 sec', 90],
  ])('reads rest "%s" as %i seconds', (cell, seconds) => {
    expect(parseOne(`Zebra Press\n4\n12\n${cell}`)[0].restSeconds).toBe(seconds);
  });

  // The row parser only treats a cell as the rest when it names sec or min, so a
  // bare number or a lone "s"/"m" is ignored there (row parsing is unchanged).
  it.each(['90', '90 s', '2 m'])('ignores the rest cell "%s" (no sec/min word)', (cell) => {
    expect(parseOne(`Zebra Press\n4\n12\n${cell}`)[0].restSeconds).toBeNull();
  });

  it('joins a parenthesised continuation line onto the name', () => {
    const ex = parseOne('Triceps Pushdown\n(Dumbbell, Rope, or EZ Bar)\n3\n12\n60 sec');
    expect(ex[0].name).toBe('Triceps Pushdown (Dumbbell, Rope, or EZ Bar)');
    expect(ex[0].sets).toBe(3);
  });

  it('turns a trailing * on the name into a back-off note and strips the *', () => {
    const ex = parseOne('Hip Hinge Row*\n3\n10\n60 sec');
    expect(ex[0]).toMatchObject({ name: 'Hip Hinge Row', notes: 'Back-off set: 20% less weight' });
  });

  it('skips a footnote line that starts with *', () => {
    const ex = parseOne('Hip Hinge Row*\n3\n10\n60 sec\n* Back-off set: reduce the weight and go to failure\nOtter Row\n3\n10\n60 sec');
    expect(ex.map((e) => e.name)).toEqual(['Hip Hinge Row', 'Otter Row']);
  });

  it('defaults reps to "10" when the row has none', () => {
    const ex = parseOne('Push Up\n3\nOtter Row\n3\n12');
    expect(ex).toEqual([
      { name: 'Push Up', sets: 3, reps: '10', restSeconds: null, notes: null },
      { name: 'Otter Row', sets: 3, reps: '12', restSeconds: null, notes: null },
    ]);
  });

  it('drops a row that has no sets', () => {
    const ex = parseOne('Mystery Move\n8 - 10\nOtter Row\n3\n12');
    expect(ex.map((e) => e.name)).toEqual(['Otter Row']);
  });
});

describe('parseMASText: tables and day names', () => {
  it('splits two tables (the second with only Sets / Reps headers) and names days from Day N + split label', () => {
    const text = [
      HEADER,
      TABLE_HEAD,
      'Zebra Press', '4', '8 - 10', '90 sec',
      'Otter Row', '3', '12', '60 sec',
      'Sets', 'Reps', 'Rest',
      'Goblet Squat', '3', '10', '90 sec',
      'Day 1', 'Upper A',
      'Day 2', 'Lower B',
    ].join('\n');
    const p = parseMASText(text);
    expect(p.days.map((d) => d.name)).toEqual(['Day 1 — Upper A', 'Day 2 — Lower B']);
    expect(p.days[0].exercises.map((e) => e.name)).toEqual(['Zebra Press', 'Otter Row']);
    expect(p.days[1].exercises.map((e) => e.name)).toEqual(['Goblet Squat']);
    expect(p.days.every((d) => d.musclesFocus === null)).toBe(true);
  });

  it('uses a bare "Day N" when no split label follows it', () => {
    const text = [TABLE_HEAD, 'Zebra Press', '4', '12', '90 sec', 'Day 1', 'Day 2'].join('\n');
    expect(parseMASText(text).days.map((d) => d.name)).toEqual(['Day 1']);
  });

  it('generates "Day N" names when the text has no day labels', () => {
    const text = [TABLE_HEAD, 'Zebra Press', '4', '12', '90 sec', 'Sets', 'Reps', 'Otter Row', '3', '12'].join('\n');
    expect(parseMASText(text).days.map((d) => d.name)).toEqual(['Day 1', 'Day 2']);
  });

  it('generates "Day N" for tables beyond the labels found', () => {
    const text = [TABLE_HEAD, 'Zebra Press', '4', '12', 'Sets', 'Reps', 'Otter Row', '3', '12', 'Day 1', 'Upper A'].join('\n');
    expect(parseMASText(text).days.map((d) => d.name)).toEqual(['Day 1 — Upper A', 'Day 2']);
  });

  it('produces no day for a table with no parseable rows', () => {
    const text = [TABLE_HEAD, 'Lorem Ipsum Row', 'Sets', 'Reps', 'Otter Row', '3', '12'].join('\n');
    const p = parseMASText(text);
    expect(p.days).toHaveLength(1);
    expect(p.days[0].exercises.map((e) => e.name)).toEqual(['Otter Row']);
  });

  // Day labels pair to tables by position, so a table that yields no day still
  // uses up its label. Pinned as today's behavior; it may or may not be intended.
  it('pairs day labels to table index even when an earlier table yields no day', () => {
    const text = [TABLE_HEAD, 'Lorem Ipsum Row', 'Sets', 'Reps', 'Otter Row', '3', '12', 'Day 1', 'Upper A', 'Day 2', 'Lower B'].join('\n');
    expect(parseMASText(text).days.map((d) => d.name)).toEqual(['Day 2 — Lower B']);
  });

  // Fallback when there are no Exercise/Sets/Reps headers: each "Day N" marker
  // starts a table, and the marker itself is not a row.
  it('falls back to "Day N" markers when there are no table headers', () => {
    const text = ['Simple Plan Name', 'Day 1', 'Goblet Squat', '3', '10', 'Day 2', 'Walking Lunge', '2', '12'].join('\n');
    const p = parseMASText(text);
    expect(p.days.map((d) => d.name)).toEqual(['Day 1', 'Day 2']);
    expect(p.days[0].exercises.map((e) => e.name)).toEqual(['Goblet Squat']);
    expect(p.days[1].exercises.map((e) => e.name)).toEqual(['Walking Lunge']);
  });

  // The trailing markers are table starts of their own, but yield no rows.
  it('fallback: a trailing label block after the last day adds no days', () => {
    const text = [
      'Simple Plan Name',
      'Day 1', 'Goblet Squat', '3', '10',
      'Day 2', 'Walking Lunge', '2', '12',
      'Day 1', 'Day 2',
    ].join('\n');
    const p = parseMASText(text);
    expect(p.days.map((d) => d.name)).toEqual(['Day 1', 'Day 2']);
    expect(p.days.map((d) => d.exercises.map((e) => e.name))).toEqual([['Goblet Squat'], ['Walking Lunge']]);
  });

  it('fallback: a day with no recognisable rows is omitted', () => {
    const text = ['Simple Plan Name', 'Day 1', 'Warm up as needed', 'Day 2', 'Walking Lunge', '2', '12'].join('\n');
    const p = parseMASText(text);
    expect(p.days).toHaveLength(1);
    expect(p.days[0].name).toBe('Day 2'); // the omitted day still uses up its label
    expect(p.days[0].exercises.map((e) => e.name)).toEqual(['Walking Lunge']);
  });

  it('fallback: a split label after the marker names the day and is not a row', () => {
    const text = ['Simple Plan Name', 'Day 1', 'Upper A', 'Goblet Squat', '3', '10'].join('\n');
    const p = parseMASText(text);
    expect(p.days.map((d) => d.name)).toEqual(['Day 1 — Upper A']);
    expect(p.days[0].exercises.map((e) => e.name)).toEqual(['Goblet Squat']);
  });
});
