// The one-time sets.completed backfill rule (scripts/completed-backfill/lib.ts).
// The tool lives in scripts/ (a one-off ops tool); its tests live here so
// `npm run test:run -w packages/api` and CI run them. All fixtures are made up.
import { describe, it, expect } from 'vitest';
import {
  COMPLETED_FLAG_DATE,
  formatCardioRow,
  formatVerdictRow,
  localDay,
  parseBeforeFile,
  parseIdList,
  planBackfill,
  planResume,
  planRevert,
  toBeforeFile,
  type BackfillWorkout,
} from '../../../../scripts/completed-backfill/lib.js';
import { checkListing, withRetry } from '../../../../scripts/completed-backfill/apply.js';

let nextSetId = 1;
/**
 * `flags`: one char per set.
 *   '1' ticked by the lifter      '0' unticked
 *   'A' ticked by Apple ingest    'c' unticked cardio    'm' unticked cardio with a recorded duration/distance
 */
function workout(id: number, date: string, flags: string, startedAt: string | null = null, endedAt: string | null = null): BackfillWorkout {
  return {
    id,
    date,
    startedAt,
    endedAt,
    exerciseCount: flags.length > 0 ? 1 : 0,
    sets: [...flags].map((f) => ({
      id: nextSetId++,
      completed: f === '1' || f === 'A',
      apple: f === 'A',
      cardio: f === 'c' || f === 'm' || f === 'A',
      measuredCardio: f === 'm',
    })),
  };
}
const verdictOf = (plan: ReturnType<typeof planBackfill>, id: number) => plan.verdicts.find((v) => v.id === id)!.verdict;
const applyPlan = (ws: BackfillWorkout[], ids: number[], completed = true) => {
  const set = new Set(ids);
  return ws.map((w) => ({ ...w, sets: w.sets.map((s) => (set.has(s.id) ? { ...s, completed } : s)) }));
};

describe('planBackfill', () => {
  it('pre-flag: a workout dated before the flag existed with no ticks is all performed', () => {
    const w = workout(1, '2025-03-01', '000');
    const plan = planBackfill([w]);
    expect(verdictOf(plan, 1)).toBe('pre_flag');
    expect(plan.setIdsToComplete).toEqual(w.sets.map((s) => s.id));
    expect(plan.changes).toEqual([{ workoutId: 1, date: '2025-03-01', startedAt: null, endedAt: null, setIds: w.sets.map((s) => s.id) }]);
    expect(plan.totals).toMatchObject({ sets: 3, setsAlreadyCompleted: 0, setsToComplete: 3, setsLeftUnticked: 0 });
  });

  it('the day the flag shipped is no longer pre-flag', () => {
    const plan = planBackfill([workout(1, '2026-04-19', '00'), workout(2, COMPLETED_FLAG_DATE, '00')]);
    expect(verdictOf(plan, 1)).toBe('pre_flag');
    expect(verdictOf(plan, 2)).toBe('ambiguous');
  });

  it('partial: once any set is ticked, the unticked ones stay unticked', () => {
    const plan = planBackfill([workout(1, '2026-07-01', '1100')]);
    expect(verdictOf(plan, 1)).toBe('partial');
    expect(plan.setIdsToComplete).toEqual([]);
    expect(plan.totals).toMatchObject({ setsAlreadyCompleted: 2, setsToComplete: 0, setsLeftUnticked: 2 });
  });

  it('partial also applies before the flag date (a tick is a tick)', () => {
    const plan = planBackfill([workout(1, '2026-01-05', '10')]);
    expect(verdictOf(plan, 1)).toBe('partial');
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

  it('not back-dated when the later live workout was inserted AFTER it, or is dated the same day', () => {
    const later = planBackfill([workout(10, '2026-12-03', '000'), workout(11, '2026-12-05', '111', '2026-12-05T18:00:00.000Z')]);
    expect(verdictOf(later, 10)).toBe('ambiguous');
    const sameDay = planBackfill([workout(10, '2026-12-05', '111', '2026-12-05T18:00:00.000Z'), workout(11, '2026-12-05', '000')]);
    expect(verdictOf(sameDay, 11)).toBe('ambiguous');
  });

  it('back-dating compares calendar days in the user timezone, not UTC', () => {
    // 02:30 UTC on Dec 6 is still Dec 5 in Chicago, so a workout dated Dec 5 is not "before" it.
    const plan = planBackfill([workout(10, '2026-12-05', '111', '2026-12-06T02:30:00.000Z'), workout(11, '2026-12-05', '000')]);
    expect(verdictOf(plan, 11)).toBe('ambiguous');
    expect(localDay('2026-12-06T02:30:00.000Z')).toBe('2026-12-05');
    expect(localDay('not a date')).toBeNull();
  });

  it('confirmed: --performed ticks an ambiguous (or partial) workout', () => {
    const a = workout(1, '2026-05-15', '000');
    const b = workout(2, '2026-06-01', '10');
    const plan = planBackfill([a, b], { performedIds: [1, 2] });
    expect(verdictOf(plan, 1)).toBe('confirmed');
    expect(verdictOf(plan, 2)).toBe('confirmed');
    expect(plan.setIdsToComplete).toEqual([...a.sets.map((s) => s.id), b.sets[1].id]);
  });

  it('reports --performed / --performed-cardio ids that match nothing', () => {
    const plan = planBackfill([workout(1, '2026-05-15', '0')], { performedIds: [1, 99], performedCardioIds: [98] });
    expect(plan.unknownIds).toEqual([99, 98]);
  });

  it('already-done and empty workouts are untouched', () => {
    const plan = planBackfill([workout(1, '2026-06-01', '111'), workout(2, '2026-06-02', '')]);
    expect(verdictOf(plan, 1)).toBe('already_done');
    expect(verdictOf(plan, 2)).toBe('empty');
    expect(plan.changes).toEqual([]);
  });

  it('is idempotent: applying the plan leaves nothing to do', () => {
    const ws = [workout(1, '2024-01-01', '000'), workout(2, '2026-07-01', '10'), workout(3, '2026-05-15', '00')];
    const first = planBackfill(ws);
    const second = planBackfill(applyPlan(ws, first.setIdsToComplete));
    expect(second.setIdsToComplete).toEqual([]);
    expect(second.totals.setsLeftUnticked).toBe(first.totals.setsLeftUnticked);
  });

  it('totals add up, and count the live-started workouts the plan touches', () => {
    const plan = planBackfill([
      workout(1, '2024-01-01', '000'),
      workout(2, '2026-07-01', '110'),
      workout(3, '2026-05-15', '00'),
      workout(4, '2026-08-01', '11'),
      workout(5, '2026-02-01', '00', '2026-02-01T18:00:00.000Z', '2026-02-01T19:00:00.000Z'),
      workout(6, '2026-02-02', '0', '2026-02-02T18:00:00.000Z', null),
    ]);
    const t = plan.totals;
    expect(t.sets).toBe(13);
    expect(t.setsAlreadyCompleted + t.setsToComplete + t.setsLeftUnticked).toBe(t.sets);
    expect(plan.setIdsToComplete).toHaveLength(t.setsToComplete);
    expect(plan.changes.flatMap((c) => c.setIds)).toEqual(plan.setIdsToComplete);
    expect(t.liveWorkoutsTouched).toBe(2);
    expect(t.liveOpenEndedTouched).toBe(1);
  });
});

describe('Apple-ingested ticks do not make a workout "partial"', () => {
  it('pre-flag workout whose only tick came from Apple ingest is still pre-flag: its lifts are ticked', () => {
    const w = workout(1, '2026-03-01', '000A');
    const plan = planBackfill([w]);
    expect(verdictOf(plan, 1)).toBe('pre_flag');
    expect(plan.setIdsToComplete).toEqual(w.sets.slice(0, 3).map((s) => s.id));
    expect(plan.verdicts[0]).toMatchObject({ tickedCount: 1, tickedByLifter: 0 });
  });

  it('after the flag: only an Apple tick and no proof is ambiguous, not partial', () => {
    const plan = planBackfill([workout(1, '2026-09-01', '00A')]);
    expect(verdictOf(plan, 1)).toBe('ambiguous');
    expect(plan.setIdsToComplete).toEqual([]);
  });

  it('a lifter tick still makes it partial, with or without Apple sets', () => {
    expect(verdictOf(planBackfill([workout(1, '2026-09-01', '10A')]), 1)).toBe('partial');
  });

  it('a workout that is only Apple sets is already done', () => {
    expect(verdictOf(planBackfill([workout(1, '2026-09-01', 'A')]), 1)).toBe('already_done');
  });
});

describe('unticked cardio in partly ticked workouts is the owner\'s call', () => {
  it('is never ticked automatically, measured or not, and is listed for review', () => {
    const w = workout(1, '2026-08-01', '11cm0');
    const plan = planBackfill([w]);
    expect(verdictOf(plan, 1)).toBe('partial');
    expect(plan.setIdsToComplete).toEqual([]);
    expect(plan.cardioReview).toEqual([
      { id: 1, date: '2026-08-01', untickedCardio: 2, withRecordedDurationOrDistance: 1, tickedCount: 2, setCount: 5, live: false },
    ]);
  });

  it('--performed-cardio ticks only the cardio sets of that workout', () => {
    const w = workout(1, '2026-08-01', '11cm0');
    const other = workout(2, '2026-08-02', '1c');
    const plan = planBackfill([w, other], { performedCardioIds: [1] });
    expect(plan.setIdsToComplete).toEqual([w.sets[2].id, w.sets[3].id]);
    expect(plan.totals).toMatchObject({ setsToComplete: 2, cardioConfirmed: 2 });
    // The strength set stays unticked; the other workout is still up for review.
    expect(plan.totals.setsLeftUnticked).toBe(2);
    expect(plan.cardioReview.map((r) => r.id)).toEqual([2]);
  });

  it('a partial workout with no unticked cardio is not in the review list', () => {
    expect(planBackfill([workout(1, '2026-08-01', '110')]).cardioReview).toEqual([]);
  });

  it('review rows carry structure only', () => {
    const plan = planBackfill([workout(9, '2026-08-01', '1m')]);
    expect(formatCardioRow(plan.cardioReview[0])).toBe('9 | 2026-08-01 | 1 unticked cardio (1 with a recorded duration/distance) | 1/2 sets ticked | no live session');
  });
});

describe('before-file, resume and revert', () => {
  const live = () => workout(5, '2026-02-01', '000', '2026-02-01T18:00:00.000Z', '2026-02-01T19:00:00.000Z');

  it('the before-file records each touched workout with its timestamps and set ids, nothing else', () => {
    const ws = [workout(1, '2024-01-01', '00'), live(), workout(3, '2026-07-01', '10')];
    const plan = planBackfill(ws);
    const file = toBeforeFile(plan, { apiBase: 'http://localhost:3055', createdAt: '2026-12-09T00:00:00.000Z', performedIds: [], performedCardioIds: [] });
    expect(file.workouts).toEqual([
      { id: 1, startedAt: null, endedAt: null, setIds: ws[0].sets.map((s) => s.id) },
      { id: 5, startedAt: '2026-02-01T18:00:00.000Z', endedAt: '2026-02-01T19:00:00.000Z', setIds: ws[1].sets.map((s) => s.id) },
    ]);
    expect(JSON.stringify(file)).not.toMatch(/reps|weight/i);
    expect(parseBeforeFile(JSON.parse(JSON.stringify(file)))).toEqual(file);
  });

  it('rejects files that are not a version-2 before-file', () => {
    expect(() => parseBeforeFile([{ id: 1, name: 'x' }])).toThrow(/before-file/);
    expect(() => parseBeforeFile({ kind: 'fitlocal-completed-backfill', setIds: [1, 2] })).toThrow(/before-file/);
    expect(() => parseBeforeFile({ kind: 'fitlocal-completed-backfill', version: 2, workouts: [{ id: 1, setIds: ['x'] }] })).toThrow(/before-file/);
  });

  it('BUG GUARD: a run interrupted mid-workout looks "partial" to a fresh plan, which would abandon the rest', () => {
    const ws = [workout(1, '2024-01-01', '0000')];
    const plan = planBackfill(ws);
    const interrupted = applyPlan(ws, plan.setIdsToComplete.slice(0, 2));
    const fresh = planBackfill(interrupted);
    expect(fresh.verdicts[0].verdict).toBe('partial');
    expect(fresh.setIdsToComplete).toEqual([]); // this is why --resume exists
  });

  it('resume completes exactly the recorded ids that are still unticked', () => {
    const ws = [workout(1, '2024-01-01', '0000'), live(), workout(3, '2026-05-15', '00')];
    const plan = planBackfill(ws);
    const file = toBeforeFile(plan, { apiBase: 'http://localhost:3055', createdAt: 'x', performedIds: [], performedCardioIds: [] });
    // Interrupted after two sets of workout 1; workout 5 untouched.
    const interrupted = applyPlan(ws, plan.setIdsToComplete.slice(0, 2));
    const resume = planResume(file, interrupted);
    expect(resume.changes).toEqual([
      { workoutId: 1, date: '2024-01-01', startedAt: null, endedAt: null, setIds: ws[0].sets.slice(2).map((s) => s.id) },
      { workoutId: 5, date: '2026-02-01', startedAt: '2026-02-01T18:00:00.000Z', endedAt: '2026-02-01T19:00:00.000Z', setIds: ws[1].sets.map((s) => s.id) },
    ]);
    expect(resume.alreadyDone).toBe(2);
    // The ambiguous workout was never in the plan and is not touched by a resume.
    expect(resume.changes.some((c) => c.workoutId === 3)).toBe(false);
    // After the resume there is nothing left.
    const finished = applyPlan(interrupted, resume.changes.flatMap((c) => c.setIds));
    expect(planResume(file, finished).changes).toEqual([]);
  });

  it('resume restores the ORIGINAL ended_at from the file even when every set is already ticked', () => {
    const ws = [live()];
    const plan = planBackfill(ws);
    const file = toBeforeFile(plan, { apiBase: 'http://localhost:3055', createdAt: 'x', performedIds: [], performedCardioIds: [] });
    // All sets written, but the run died before ended_at was put back (it now holds the run time).
    const stamped = applyPlan(ws, plan.setIdsToComplete).map((w) => ({ ...w, endedAt: '2026-12-09T15:00:00.000Z' }));
    const resume = planResume(file, stamped);
    expect(resume.changes).toEqual([{ workoutId: 5, date: '2026-02-01', startedAt: '2026-02-01T18:00:00.000Z', endedAt: '2026-02-01T19:00:00.000Z', setIds: [] }]);
  });

  it('resume reports recorded sets and workouts that no longer exist', () => {
    const ws = [workout(1, '2024-01-01', '00'), workout(2, '2024-01-02', '0')];
    const file = toBeforeFile(planBackfill(ws), { apiBase: 'x', createdAt: 'x', performedIds: [], performedCardioIds: [] });
    const now = [{ ...ws[0], sets: ws[0].sets.slice(0, 1) }];
    const resume = planResume(file, now);
    expect(resume.missingSetIds).toEqual([ws[0].sets[1].id, ws[1].sets[0].id]);
    expect(resume.changes.map((c) => c.setIds)).toEqual([[ws[0].sets[0].id]]);
  });

  it('revert unticks only sets the backfill changed that are still ticked, and keeps the timestamps as they are now', () => {
    const ws = [workout(1, '2024-01-01', '000'), live(), workout(3, '2026-07-01', '10')];
    const plan = planBackfill(ws);
    const file = toBeforeFile(plan, { apiBase: 'x', createdAt: 'x', performedIds: [], performedCardioIds: [] });
    let applied = applyPlan(ws, plan.setIdsToComplete);
    // Since the backfill: one set unticked by hand, one deleted.
    applied = applied.map((w) => (w.id === 1 ? { ...w, sets: [{ ...w.sets[0], completed: false }, w.sets[1]] } : w));
    const revert = planRevert(file, applied);
    expect(revert.changes).toEqual([
      { workoutId: 1, date: '2024-01-01', startedAt: null, endedAt: null, setIds: [ws[0].sets[1].id] },
      { workoutId: 5, date: '2026-02-01', startedAt: '2026-02-01T18:00:00.000Z', endedAt: '2026-02-01T19:00:00.000Z', setIds: ws[1].sets.map((s) => s.id) },
    ]);
    expect(revert.alreadyUnticked).toEqual([ws[0].sets[0].id]);
    expect(revert.missingSetIds).toEqual([ws[0].sets[2].id]);
    // The lifter's own tick in workout 3 was never in the file.
    expect(revert.changes.some((c) => c.workoutId === 3)).toBe(false);
  });

  it('round trip: backfill then revert restores the original flags', () => {
    const ws = [workout(1, '2024-01-01', '000'), workout(2, '2026-07-01', '10')];
    const plan = planBackfill(ws);
    const file = toBeforeFile(plan, { apiBase: 'x', createdAt: 'x', performedIds: [], performedCardioIds: [] });
    const applied = applyPlan(ws, plan.setIdsToComplete);
    const restored = applyPlan(applied, planRevert(file, applied).changes.flatMap((c) => c.setIds), false);
    expect(restored.map((w) => w.sets.map((s) => s.completed))).toEqual(ws.map((w) => w.sets.map((s) => s.completed)));
  });
});

describe('helpers', () => {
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

describe('listing check (GET /workouts orders by date only, so same-date pages could shift)', () => {
  it('accepts pages with no repeats that agree with a second pass', () => {
    expect(checkListing([[1, 2], [3]], [[3, 1], [2]])).toEqual([1, 2, 3]);
  });
  it('fails when a workout appears twice (then another one was skipped)', () => {
    expect(() => checkListing([[1, 2], [2]], [[1, 2], [3]])).toThrow(/3 rows but 2 different workouts/);
  });
  it('fails when the two passes disagree', () => {
    expect(() => checkListing([[1, 2], [3]], [[1, 2], [4]])).toThrow(/two passes/i);
  });
});

describe('withRetry', () => {
  const noSleep = () => Promise.resolve();
  it('retries 429 and 5xx with backoff, then returns the good reply', async () => {
    const statuses = [503, 429, 200];
    const waits: number[] = [];
    const res = await withRetry(async () => ({ status: statuses.shift()!, ok: statuses.length === 0, body: null }), { sleep: async (ms) => { waits.push(ms); } });
    expect(res.status).toBe(200);
    expect(waits).toEqual([1000, 2000]);
  });
  it('does not retry a 4xx: that is an answer', async () => {
    let calls = 0;
    const res = await withRetry(async () => { calls++; return { status: 404, ok: false, body: null }; }, { sleep: noSleep });
    expect(res.status).toBe(404);
    expect(calls).toBe(1);
  });
  it('gives up after the attempt limit and returns the last reply', async () => {
    let calls = 0;
    const res = await withRetry(async () => { calls++; return { status: 500, ok: false, body: null }; }, { sleep: noSleep, attempts: 4 });
    expect(res.status).toBe(500);
    expect(calls).toBe(4);
  });
});
