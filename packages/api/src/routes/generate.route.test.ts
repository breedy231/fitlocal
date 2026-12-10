// GET /generate-workout, the route behind the generate page. lib/generator.test.ts
// covers the algorithm on a hand-built DB; nothing covered the route's own
// decisions: which equipment list it resolves, when the active program takes
// over, the injury restriction, the training mode, and the calorie-deficit
// volume trim, which must read the row for the user's (Central) day.
//
// Schema comes from migrate.ts on a throwaway DATABASE_PATH. The catalog,
// program, goals and numbers below are made up (10000 kcal maintenance, dates in 2099).
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';

const TMP_DB = path.join(os.tmpdir(), `fitlocal-generate-route-${randomUUID()}.db`);
const ORIGINAL_TZ = process.env.TZ;

let app: FastifyInstance;
let sqlite: import('better-sqlite3').Database;
const ex: Record<string, number> = {};

// name -> equipment tags
const CATALOG: Record<string, string[]> = {
  'Barbell Bench Press': ['barbell', 'flat-bench'],
  'Dumbbell Shoulder Press': ['dumbbell'],
  'Dumbbell Incline Bench Press': ['dumbbell', 'incline-bench'],
  'Dumbbell Kickbacks': ['dumbbell'],
  'Machine Fly': ['machine'],
  'Push Up': [],
  'Cable Tricep Pushdown': ['cable'],
  'Lat Pulldown': ['cable'],
  'Dumbbell Row': ['dumbbell'],
  'Preacher Curl': ['ez-bar'],
  'Back Squat': ['barbell', 'squat-rack'],
  'Seated Leg Curl': ['machine'],
  'Plank': [],
  'Treadmill Walk': ['treadmill'],
  'Running': [],
  'Hamstring Stretch': [],
};

interface Generated {
  dayType: string;
  trainingMode: string;
  isInCut: boolean;
  programDriven?: boolean;
  volumeReductionPct?: number;
  injuryLabel?: string;
  injuryRemoved?: string[];
  runsThisWeek?: number;
  runsTarget?: number;
  exercises: {
    id: number;
    name: string;
    suggestedSets: number;
    suggestedReps: number;
    suggestedWeightKg: number;
    isCardio: boolean;
    restSeconds: number;
    supersetGroup?: number;
    suggestedDurationSec?: number;
  }[];
}

const PULL_ONLY = ['Lat Pulldown', 'Dumbbell Row', 'Preacher Curl'];
const LEGS_ONLY = ['Back Squat', 'Seated Leg Curl'];

beforeAll(async () => {
  process.env.TZ = 'UTC';
  process.env.DATABASE_PATH = TMP_DB;
  await import('../migrate.js');
  sqlite = (await import('../db.js')).sqlite;
  const insert = sqlite.prepare('INSERT INTO exercises (name, equipment) VALUES (?, ?)');
  for (const [name, equipment] of Object.entries(CATALOG)) {
    ex[name] = Number(insert.run(name, JSON.stringify(equipment)).lastInsertRowid);
  }
  const { applyErrorHandler } = await import('../lib/http.js');
  const { generateRoutes } = await import('./generate.js');
  app = Fastify();
  applyErrorHandler(app);
  await app.register(generateRoutes);
  await app.ready();
});

beforeEach(() => {
  for (const table of ['active_program', 'programs', 'injury_restrictions', 'user_goals', 'health_snapshots', 'workouts']) {
    sqlite.prepare(`DELETE FROM ${table}`).run();
  }
});

afterEach(() => vi.useRealTimers());

afterAll(async () => {
  await app?.close();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + ext); } catch { /* ignore */ }
  }
});

function freeze(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

async function generate(query: string): Promise<Generated> {
  const res = await app.inject({ method: 'GET', url: `/generate-workout?${query}` });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

const names = (w: Generated) => w.exercises.map(e => e.name);
const profileId = (name: string) =>
  (sqlite.prepare('SELECT id FROM equipment_profiles WHERE name = ?').get(name) as { id: number }).id;

describe('GET /generate-workout', () => {
  it('needs a known dayType', async () => {
    const missing = await app.inject({ method: 'GET', url: '/generate-workout' });
    expect(missing.statusCode).toBe(400);
    const unknown = await app.inject({ method: 'GET', url: '/generate-workout?dayType=arms' });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error).toMatch(/Unknown day type/);
  });

  it('a push day has push lifts, core and cardio: no pull or leg lifts, and never a stretch', async () => {
    const w = await generate('dayType=push');
    expect(w.dayType).toBe('push');
    expect(w.trainingMode).toBe('normal');
    expect(w.programDriven).toBeUndefined();
    const picked = names(w);
    expect(picked).toContain('Barbell Bench Press');
    expect(picked).toContain('Plank');
    for (const other of [...PULL_ONLY, ...LEGS_ONLY, 'Hamstring Stretch']) expect(picked).not.toContain(other);
    expect(new Set(picked).size).toBe(picked.length); // no exercise twice

    const cardio = w.exercises.filter(e => e.isCardio);
    expect(cardio).toHaveLength(1);
    expect(cardio[0]).toMatchObject({ suggestedSets: 1, suggestedWeightKg: 0 });
    expect(cardio[0].suggestedDurationSec).toBeGreaterThan(0);
    // Cardio closes the session.
    expect(w.exercises[w.exercises.length - 1].isCardio).toBe(true);
    for (const e of w.exercises.filter(x => !x.isCardio)) {
      expect(e.suggestedSets, e.name).toBeGreaterThanOrEqual(1);
      expect(e.suggestedReps, e.name).toBeGreaterThanOrEqual(1);
      expect(e.suggestedWeightKg, e.name).toBeGreaterThanOrEqual(0);
    }
  });

  it('a pull day and a legs day stay on their own muscles', async () => {
    const pull = names(await generate('dayType=pull'));
    expect(pull).toEqual(expect.arrayContaining(['Lat Pulldown', 'Dumbbell Row']));
    expect(pull).not.toContain('Barbell Bench Press');
    expect(pull).not.toContain('Back Squat');
    const legs = names(await generate('dayType=legs'));
    expect(legs).toEqual(expect.arrayContaining(LEGS_ONLY));
    expect(legs).not.toContain('Lat Pulldown');
    expect(legs).not.toContain('Barbell Bench Press');
  });

  it('duration=30 gives a shorter session than the default', async () => {
    const short = await generate('dayType=push&duration=30');
    const full = await generate('dayType=push');
    const strength = (w: Generated) => w.exercises.filter(e => !e.isCardio && e.name !== 'Plank').length;
    expect(strength(short)).toBeLessThanOrEqual(4);
    expect(strength(short)).toBeLessThan(strength(full));
    expect(short.exercises.find(e => e.isCardio)!.suggestedDurationSec).toBe(600);
  });

  it('supersets=false leaves every exercise ungrouped', async () => {
    const w = await generate('dayType=fullbody&supersets=false');
    expect(w.exercises.filter(e => e.supersetGroup != null)).toEqual([]);
    const paired = await generate('dayType=fullbody');
    expect(paired.exercises.some(e => e.supersetGroup != null)).toBe(true);
  });
});

describe('equipment', () => {
  const NEEDS_GYM = ['Barbell Bench Press', 'Machine Fly', 'Cable Tricep Pushdown', 'Dumbbell Incline Bench Press'];

  it('profileId limits the workout to what that location has', async () => {
    const w = await generate(`dayType=push&profileId=${profileId('Travel')}`);
    const picked = names(w);
    for (const name of NEEDS_GYM) expect(picked).not.toContain(name);
    expect(picked).toEqual(expect.arrayContaining(['Dumbbell Shoulder Press', 'Push Up']));
    // The seeded Travel profile lists "cardio", so a cardio block is still there.
    expect(w.exercises.filter(e => e.isCardio)).toHaveLength(1);
  });

  it('a custom profile is read from the database on each request', async () => {
    const id = Number(
      sqlite
        .prepare('INSERT INTO equipment_profiles (name, available_equipment) VALUES (?, ?)')
        .run('GenTest Garage', JSON.stringify(['barbell', 'flat-bench']))
        .lastInsertRowid,
    );
    const w = await generate(`dayType=push&profileId=${id}`);
    const picked = names(w);
    expect(picked).toContain('Barbell Bench Press');
    for (const name of ['Dumbbell Shoulder Press', 'Machine Fly', 'Cable Tricep Pushdown']) expect(picked).not.toContain(name);
    // No treadmill in the garage: only cardio that needs no machine is offered.
    expect(w.exercises.filter(e => e.isCardio).map(e => e.name)).toEqual(['Running']);
    sqlite.prepare('DELETE FROM equipment_profiles WHERE id = ?').run(id);
  });

  it('the Full Gym profile, an unknown profile and no profile all mean no restriction', async () => {
    for (const query of [`profileId=${profileId('Full Gym')}`, 'profileId=999999', 'equipment=full', '']) {
      const picked = names(await generate(`dayType=push&${query}`));
      expect(picked, query).toContain('Barbell Bench Press');
      expect(picked.some(n => NEEDS_GYM.includes(n) && n !== 'Barbell Bench Press'), query).toBe(true);
    }
  });

  it('legacy equipment=travel still filters; a profileId wins over it', async () => {
    const travel = names(await generate('dayType=push&equipment=travel'));
    expect(travel).not.toContain('Barbell Bench Press');
    const both = names(await generate(`dayType=push&equipment=travel&profileId=${profileId('Full Gym')}`));
    expect(both).toContain('Barbell Bench Press'); // Full Gym means no restriction
  });
});

describe('active program', () => {
  function seedProgram(currentDayIndex = 0) {
    const programId = Number(sqlite.prepare("INSERT INTO programs (name) VALUES ('GenTest PPL')").run().lastInsertRowid);
    const day = sqlite.prepare('INSERT INTO program_days (program_id, name, day_order) VALUES (?, ?, ?)');
    const pushDay = Number(day.run(programId, 'Push Day', 0).lastInsertRowid);
    const pullDay = Number(day.run(programId, 'Pull Day', 1).lastInsertRowid);
    const pe = sqlite.prepare(
      'INSERT INTO program_exercises (program_day_id, exercise_name, exercise_id, display_order, target_sets, target_reps, rest_seconds) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    pe.run(pushDay, 'Machine Fly', ex['Machine Fly'], 0, 4, '12', 75);
    pe.run(pushDay, 'Some Unlinked Lift', null, 1, 3, '10', null);
    pe.run(pushDay, 'Push Up', ex['Push Up'], 2, 2, 'AMRAP', null);
    pe.run(pushDay, 'Treadmill Walk', ex['Treadmill Walk'], 3, 1, '20', null);
    pe.run(pullDay, 'Dumbbell Row', ex['Dumbbell Row'], 0, 5, '8', null);
    sqlite
      .prepare("INSERT INTO active_program (program_id, start_date, current_day_index) VALUES (?, '2099-01-05', ?)")
      .run(programId, currentDayIndex);
  }

  it("follows the program's current day as written: its exercises, order, sets, reps and rest", async () => {
    seedProgram(0);
    const w = await generate('dayType=push');
    expect(w.programDriven).toBe(true);
    expect(names(w)).toEqual(['Machine Fly', 'Push Up', 'Treadmill Walk']); // the unlinked row is skipped
    expect(w.exercises[0]).toMatchObject({ suggestedSets: 4, suggestedReps: 12, restSeconds: 75, isCardio: false });
    expect(w.exercises[1].suggestedSets).toBe(2);
    expect(w.exercises[2]).toMatchObject({ isCardio: true, suggestedSets: 1, suggestedWeightKg: 0 });
  });

  it('a day type that is not the current program day is generated normally', async () => {
    seedProgram(0);
    const w = await generate('dayType=pull');
    expect(w.programDriven).toBeUndefined();
    expect(names(w)).toContain('Lat Pulldown');
  });

  it('uses the day the program has advanced to, wrapping past the last day', async () => {
    seedProgram(1);
    const pull = await generate('dayType=pull');
    expect(pull.programDriven).toBe(true);
    expect(pull.exercises.map(e => [e.name, e.suggestedSets, e.suggestedReps])).toEqual([['Dumbbell Row', 5, 8]]);
    expect((await generate('dayType=push')).programDriven).toBeUndefined();

    sqlite.prepare('UPDATE active_program SET current_day_index = 2').run(); // 2 days: index 2 is day 0 again
    expect((await generate('dayType=push')).programDriven).toBe(true);
  });

  it('a program with no days does not break generation', async () => {
    const programId = Number(sqlite.prepare("INSERT INTO programs (name) VALUES ('GenTest Empty')").run().lastInsertRowid);
    sqlite.prepare("INSERT INTO active_program (program_id, start_date, current_day_index) VALUES (?, '2099-01-05', 0)").run(programId);
    const w = await generate('dayType=push');
    expect(w.programDriven).toBeUndefined();
    expect(w.exercises.length).toBeGreaterThan(0);
  });
});

describe('injury restriction', () => {
  const restrict = (fields: Record<string, unknown>) =>
    sqlite
      .prepare('INSERT INTO injury_restrictions (label, avoid_patterns, avoid_muscles, avoid_exercise_ids) VALUES (?, ?, ?, ?)')
      .run(
        'GenTest shoulder',
        JSON.stringify(fields.patterns ?? []),
        JSON.stringify(fields.muscles ?? []),
        JSON.stringify(fields.ids ?? []),
      );

  it('removes an avoided exercise and names the restriction', async () => {
    restrict({ ids: [ex['Barbell Bench Press']], patterns: ['overhead'] });
    const w = await generate('dayType=push');
    expect(w.injuryLabel).toBe('GenTest shoulder');
    expect(names(w)).not.toContain('Barbell Bench Press');
    expect(names(w)).not.toContain('Dumbbell Shoulder Press'); // overhead
    expect(names(w)).toContain('Machine Fly');
  });

  it('a cleared restriction no longer applies', async () => {
    restrict({ ids: [ex['Barbell Bench Press']] });
    sqlite.prepare("UPDATE injury_restrictions SET cleared_at = '2099-01-10T00:00:00Z'").run();
    const w = await generate('dayType=push');
    expect(w.injuryLabel).toBeUndefined();
    expect(names(w)).toContain('Barbell Bench Press');
  });

  it('also applies to a program day, and says what it took out', async () => {
    const programId = Number(sqlite.prepare("INSERT INTO programs (name) VALUES ('GenTest Injury')").run().lastInsertRowid);
    const dayId = Number(
      sqlite.prepare("INSERT INTO program_days (program_id, name, day_order) VALUES (?, 'Push', 0)").run(programId).lastInsertRowid,
    );
    const pe = sqlite.prepare('INSERT INTO program_exercises (program_day_id, exercise_name, exercise_id, display_order) VALUES (?, ?, ?, ?)');
    pe.run(dayId, 'Barbell Bench Press', ex['Barbell Bench Press'], 0);
    pe.run(dayId, 'Machine Fly', ex['Machine Fly'], 1);
    sqlite.prepare("INSERT INTO active_program (program_id, start_date) VALUES (?, '2099-01-05')").run(programId);
    restrict({ ids: [ex['Barbell Bench Press']] });

    const w = await generate('dayType=push');
    expect(w.programDriven).toBe(true);
    expect(names(w)).toEqual(['Machine Fly']);
    expect(w.injuryRemoved).toEqual(['Barbell Bench Press']);
    expect(w.injuryLabel).toBe('GenTest shoulder');
  });
});

describe('calorie-deficit volume trim', () => {
  const setGoals = (fields: Record<string, unknown>) => {
    const cols = Object.keys(fields);
    sqlite.prepare(`INSERT INTO user_goals (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...Object.values(fields));
  };
  const logCalories = (date: string, calories: number) =>
    sqlite.prepare('INSERT INTO health_snapshots (date, calories) VALUES (?, ?)').run(date, calories);

  // 8:30 pm CST on Dec 9. In UTC it is already Dec 10.
  const evening = '2099-12-10T02:30:00Z';

  // The trim reads the 7 complete Central days before today and needs 3 of them.
  const logPastDays = (calories: number) => {
    for (const d of ['2099-12-06', '2099-12-07', '2099-12-08']) logCalories(d, calories);
  };

  it('trims sets from the recent (Central) daily average, at most 20%, and never below 2 sets', async () => {
    freeze(evening);
    const base = await generate('dayType=push&supersets=false');
    expect(base.volumeReductionPct).toBeUndefined();

    setGoals({ maintenance_calories: 10000 });
    logPastDays(6000); // 40% under maintenance
    const trimmed = await generate('dayType=push&supersets=false');
    expect(trimmed.volumeReductionPct).toBe(20);
    expect(names(trimmed)).toEqual(names(base));
    for (const [i, e] of trimmed.exercises.entries()) {
      expect(e.suggestedSets, e.name).toBe(Math.max(Math.min(2, base.exercises[i].suggestedSets), Math.round(base.exercises[i].suggestedSets * 0.8)));
    }
  });

  it("does not use tomorrow's row, which is the server's UTC date in the evening", async () => {
    freeze(evening);
    setGoals({ maintenance_calories: 10000 });
    logCalories('2099-12-10', 6000);
    expect((await generate('dayType=push')).volumeReductionPct).toBeUndefined();
  });

  it('scales between a 10% and a 30% deficit and ignores a small one or a day with nothing logged', async () => {
    freeze(evening);
    setGoals({ maintenance_calories: 10000 });
    expect((await generate('dayType=push')).volumeReductionPct).toBeUndefined(); // nothing logged
    logPastDays(9200); // 8% under
    expect((await generate('dayType=push')).volumeReductionPct).toBeUndefined();
    sqlite.prepare('UPDATE health_snapshots SET calories = 8000').run(); // 20% under
    expect((await generate('dayType=push')).volumeReductionPct).toBe(10);
    sqlite.prepare('UPDATE health_snapshots SET calories = 0').run(); // a zero is "not logged"
    expect((await generate('dayType=push')).volumeReductionPct).toBeUndefined();
  });

  it('lean-out mode reports itself and takes no trim from one day of deficit', async () => {
    freeze(evening);
    setGoals({ maintenance_calories: 10000, goal_mode: 'leanout' });
    logCalories('2099-12-09', 6000);
    const w = await generate('dayType=push');
    expect(w.trainingMode).toBe('leanout');
    expect(w.volumeReductionPct).toBeUndefined();
    // Low-impact cardio only.
    expect(w.exercises.filter(e => e.isCardio).map(e => e.name)).toEqual(['Treadmill Walk']);
  });

  it('goal cut trains as lean-out but puts the run back in, and reports the weekly run count', async () => {
    freeze(evening);
    setGoals({ maintenance_calories: 10000, goal_mode: 'cut' });
    const w = await generate('dayType=push');
    expect(w.trainingMode).toBe('leanout');
    expect(w.exercises.filter(e => e.isCardio).map(e => e.name)).toEqual(['Running']);
    expect(w.runsThisWeek).toBe(0);
    expect(w.runsTarget).toBe(3);
  });

  it('a cut window is decided by the Central date: it is still on at 8:30 pm on its last day', async () => {
    freeze(evening);
    setGoals({ cut_start_date: '2099-11-01', cut_end_date: '2099-12-09' });
    const lastDay = await generate('dayType=push');
    expect(lastDay.trainingMode).toBe('cut');
    expect(lastDay.isInCut).toBe(true);
    expect(lastDay.exercises.filter(e => e.isCardio)).toHaveLength(2); // a cut adds a second cardio block

    freeze('2099-12-10T14:00:00Z'); // 8 am CST the next morning
    expect((await generate('dayType=push')).trainingMode).toBe('normal');
  });
});
