// The one-time sets.completed backfill rule (scripts/completed-backfill/lib.ts).
// The tool lives in scripts/ (a one-off ops tool); its tests live here so
// `npm run test:run -w packages/api` and CI run them. All fixtures are made up.
import { describe, it, expect } from 'vitest';
import {
  COMPLETED_FLAG_DATE,
  formatVerdictRow,
  localDay,
  parseBeforeFile,
  parseIdList,
  planBackfill,
  planRevert,
  type BackfillWorkout,
  type BeforeFile,
} from '../../../../scripts/completed-backfill/lib.js';

let nextSetId = 1;
/** `flags`: one char per set. '1' ticked, '0' unticked, 'c' unticked cardio with a recorded duration/distance. */
function workout(id: number, date: string, flags: string, startedAt: string | null = null): BackfillWorkout {
  return {
    id,
    date,
    startedAt,
    exerciseCount: flags.length > 0 ? 1 : 0,
    sets: [...flags].map((f) => ({ id: nextSetId++, completed: f === '1', measuredCardio: f === 'c' })),
  };
}
const verdictOf = (plan: ReturnType<typeof planBackfill>, id: number) => plan.verdicts.find((v) => v.id === id)!.verdict;

describe('planBackfill', () => {
  it('pre-flag: a workout dated before the flag existed with no ticks is all performed', () => {
    const w = workout(1, '2025-03-01', '000');
    const plan = planBackfill([w]);
    expect(verdictOf(plan, 1)).toBe('pre_flag');
    expect(plan.setIdsToComplete).toEqual(w.sets.map((s) => s.id));
    expect(plan.totals).toMatchObject({ sets: 3, setsAlreadyCompleted: 0, setsToComplete: 3, setsLeftUnticked: 0 });
  });

  it('the day the flag shipped is no longer pre-flag', () => {
    const plan = planBackfill([workout(1, '2026-04-19', '00'), workout(2, COMPLETED_FLAG_DATE, '00')]);
    expect(verdictOf(plan, 1)).toBe('pre_flag');
    expect(verdictOf(plan, 2)).toBe('ambiguous');
  });

  it('partial: once any set is ticked, the unticked ones stay unticked', () => {
    const w = workout(1, '2026-07-01', '1100');
    const plan = planBackfill([w]);
    expect(verdictOf(plan, 1)).toBe('partial');
    expect(plan.setIdsToComplete).toEqual([]);
    expect(plan.totals).toMatchObject({ setsAlreadyCompleted: 2, setsToComplete: 0, setsLeftUnticked: 2 });
  });

  it('partial also applies before the flag date (a tick is a tick)', () => {
    const plan = planBackfill([workout(1, '2026-01-05', '10')]);
    expect(verdictOf(plan, 1)).toBe('partial');
    expect(plan.setIdsToComplete).toEqual([]);
  });

  it('partial: an unticked cardio set with a recorded duration or distance is ticked', () => {
    const w = workout(1, '2026-08-01', '110c');
    const plan = planBackfill([w]);
    expect(verdictOf(plan, 1)).toBe('partial');
    expect(plan.setIdsToComplete).toEqual([w.sets[3].id]);
    expect(plan.totals).toMatchObject({ setsToComplete: 1, setsLeftUnticked: 1, measuredCardioInPartial: 1 });
  });

  it('measured cardio alone proves nothing in a workout with no ticks', () => {
    const plan = planBackfill([workout(1, '2026-08-01', '00c')]);
    expect(verdictOf(plan, 1)).toBe('ambiguous');
    expect(plan.setIdsToComplete).toEqual([]);
  });

  it('ambiguous: no ticks after the flag date and no proof is left alone and listed', () => {
    const plan = planBackfill([workout(7, '2026-05-15', '0000', null)]);
    expect(verdictOf(plan, 7)).toBe('ambiguous');
    expect(plan.setIdsToComplete).toEqual([]);
    expect(plan.byVerdict.ambiguous).toEqual({ workouts: 1, untickedSets: 4 });
  });

  it('a generated workout started live and abandoned is ambiguous, never auto-ticked', () => {
    const plan = planBackfill([
      workout(1, '2026-09-01', '111', '2026-09-01T22:00:00.000Z'),
      workout(2, '2026-09-03', '000', '2026-09-03T22:00:00.000Z'),
    ]);
    expect(verdictOf(plan, 2)).toBe('ambiguous');
  });

  it('back-dated: created after its own date (an earlier-inserted workout was live on a later day)', () => {
    const live = workout(10, '2026-12-05', '111', '2026-12-05T18:00:00.000Z');
    const backlog = workout(11, '2026-12-03', '000');
    const plan = planBackfill([backlog, live]); // input order must not matter
    expect(verdictOf(plan, 11)).toBe('back_dated');
    expect(plan.setIdsToComplete).toEqual(backlog.sets.map((s) => s.id));
  });

  it('not back-dated when the later live workout was inserted AFTER it', () => {
    const plan = planBackfill([
      workout(10, '2026-12-03', '000'),
      workout(11, '2026-12-05', '111', '2026-12-05T18:00:00.000Z'),
    ]);
    expect(verdictOf(plan, 10)).toBe('ambiguous');
  });

  it('not back-dated when dated the same day as the earlier live workout', () => {
    const plan = planBackfill([
      workout(10, '2026-12-05', '111', '2026-12-05T18:00:00.000Z'),
      workout(11, '2026-12-05', '000'),
    ]);
    expect(verdictOf(plan, 11)).toBe('ambiguous');
  });

  it('back-dating compares calendar days in the user timezone, not UTC', () => {
    // 02:30 UTC on Dec 6 is still Dec 5 in Chicago, so a workout dated Dec 5 is not "before" it.
    const plan = planBackfill([
      workout(10, '2026-12-05', '111', '2026-12-06T02:30:00.000Z'),
      workout(11, '2026-12-05', '000'),
    ]);
    expect(verdictOf(plan, 11)).toBe('ambiguous');
    expect(localDay('2026-12-06T02:30:00.000Z')).toBe('2026-12-05');
    expect(localDay('not a date')).toBeNull();
  });

  it('confirmed: --performed ticks an ambiguous (or partial) workout', () => {
    const a = workout(1, '2026-05-15', '000');
    const b = workout(2, '2026-06-01', '10');
    const plan = planBackfill([a, b], [1, 2]);
    expect(verdictOf(plan, 1)).toBe('confirmed');
    expect(verdictOf(plan, 2)).toBe('confirmed');
    expect(plan.setIdsToComplete).toEqual([...a.sets.map((s) => s.id), b.sets[1].id]);
  });

  it('reports --performed ids that match nothing', () => {
    expect(planBackfill([workout(1, '2026-05-15', '0')], [1, 99]).unknownPerformedIds).toEqual([99]);
  });

  it('already-done and empty workouts are untouched', () => {
    const plan = planBackfill([workout(1, '2026-06-01', '111'), workout(2, '2026-06-02', '')]);
    expect(verdictOf(plan, 1)).toBe('already_done');
    expect(verdictOf(plan, 2)).toBe('empty');
    expect(plan.setIdsToComplete).toEqual([]);
  });

  it('is idempotent: applying the plan leaves nothing to do', () => {
    const ws = [workout(1, '2024-01-01', '000'), workout(2, '2026-07-01', '10'), workout(3, '2026-05-15', '00')];
    const first = planBackfill(ws);
    const ids = new Set(first.setIdsToComplete);
    const after = ws.map((w) => ({ ...w, sets: w.sets.map((s) => ({ ...s, completed: s.completed || ids.has(s.id) })) }));
    const second = planBackfill(after);
    expect(second.setIdsToComplete).toEqual([]);
    expect(second.totals.setsLeftUnticked).toBe(first.totals.setsLeftUnticked);
  });

  it('totals add up', () => {
    const plan = planBackfill([
      workout(1, '2024-01-01', '000'),
      workout(2, '2026-07-01', '110'),
      workout(3, '2026-05-15', '00'),
      workout(4, '2026-08-01', '11'),
    ]);
    const t = plan.totals;
    expect(t.sets).toBe(10);
    expect(t.setsAlreadyCompleted + t.setsToComplete + t.setsLeftUnticked).toBe(t.sets);
    expect(plan.setIdsToComplete).toHaveLength(t.setsToComplete);
  });
});

describe('planRevert', () => {
  const before: BeforeFile = {
    kind: 'fitlocal-completed-backfill',
    createdAt: '2026-12-09T00:00:00.000Z',
    apiBase: 'http://localhost:3055',
    flagDate: COMPLETED_FLAG_DATE,
    performedIds: [],
    setIds: [101, 102, 103],
  };
  const current: BackfillWorkout[] = [
    { id: 1, date: '2024-01-01', startedAt: null, exerciseCount: 1, sets: [
      { id: 101, completed: true },   // still as the backfill left it
      { id: 102, completed: false },  // unticked by hand since
      { id: 200, completed: true },   // ticked by the lifter, never in the before-file
    ] },
  ];

  it('unticks only sets the backfill changed that are still ticked', () => {
    const plan = planRevert(before, current);
    expect(plan.setIdsToUntick).toEqual([101]);
    expect(plan.alreadyUnticked).toEqual([102]);
    expect(plan.missing).toEqual([103]);
  });

  it('round trip: backfill then revert restores the original flags', () => {
    const ws = [workout(1, '2024-01-01', '000'), workout(2, '2026-07-01', '10')];
    const plan = planBackfill(ws);
    const ids = new Set(plan.setIdsToComplete);
    const applied = ws.map((w) => ({ ...w, sets: w.sets.map((s) => ({ ...s, completed: s.completed || ids.has(s.id) })) }));
    const revert = planRevert({ ...before, setIds: plan.setIdsToComplete }, applied);
    const undo = new Set(revert.setIdsToUntick);
    const restored = applied.map((w) => w.sets.map((s) => (undo.has(s.id) ? false : s.completed)));
    expect(restored).toEqual(ws.map((w) => w.sets.map((s) => s.completed)));
  });
});

describe('before-file and helpers', () => {
  it('rejects a file that is not a completed-backfill before-file', () => {
    expect(() => parseBeforeFile([{ id: 1, name: 'x' }])).toThrow(/before-file/);
    expect(() => parseBeforeFile({ kind: 'fitlocal-completed-backfill', setIds: [1, 'two'] })).toThrow(/before-file/);
    expect(parseBeforeFile({ kind: 'fitlocal-completed-backfill', setIds: [1, 2] }).setIds).toEqual([1, 2]);
  });

  it('parseIdList accepts positive integers only', () => {
    expect(parseIdList('12, 15,20')).toEqual([12, 15, 20]);
    expect(() => parseIdList('12,abc')).toThrow(/not a workout id/);
    expect(() => parseIdList('0')).toThrow(/not a workout id/);
  });

  it('report rows carry structure only (id, date, counts), never weights or reps', () => {
    const plan = planBackfill([workout(42, '2026-05-15', '000')]);
    expect(formatVerdictRow(plan.verdicts[0])).toBe('42 | 2026-05-15 | 1 exercises | 0/3 sets ticked | no live session');
  });
});
