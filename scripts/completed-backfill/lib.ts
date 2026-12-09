/**
 * Pure rules for the one-time `sets.completed` backfill (no I/O, unit-tested in
 * packages/api/src/lib/completed-backfill.test.ts).
 *
 * Why it is needed: from now on only completed sets count as performed
 * (packages/api/src/lib/performed-sets.ts). But the flag only became reliable
 * recently. Rows written before it existed, and rows written by paths that
 * never set it (CSV/Obsidian import, the old back-log page), are stored
 * completed = 0 although the work was done. Without this backfill that history
 * would vanish from progression, PRs and reports.
 *
 * The rule, per workout, looking only at its unticked sets:
 *
 *   1. already_done  every set is ticked                     -> nothing to do
 *   2. partial       at least one set is ticked              -> leave the rest
 *                    The lifter was ticking sets in this workout, so an
 *                    unticked one is a set that was not done. This is the
 *                    exact case the filter exists for.
 *                    One exception: an unticked CARDIO set that carries a
 *                    recorded duration or distance -> tick it. Those numbers
 *                    are only ever typed in by the lifter (a generated set has
 *                    none), and cardio is routinely done without tapping the
 *                    check; the Finish flow ticks unticked cardio for the same
 *                    reason (#73).
 *   3. pre_flag      no set ticked, dated before the flag    -> tick all
 *                    existed (COMPLETED_FLAG_DATE)
 *                    Ticks could not be stored yet, so "unticked" carries no
 *                    information; these are imports and old-app sessions.
 *   4. back_dated    no set ticked, never live (no started_at), and provably
 *                    created AFTER its own date               -> tick all
 *                    Proof: a workout with a lower id (so inserted earlier)
 *                    has a started_at on a later calendar day. Nobody plans a
 *                    workout for a day that has already passed: it is a
 *                    back-log of something that happened.
 *   5. confirmed     listed with --performed by the owner     -> tick all
 *   6. ambiguous     no set ticked, none of the above         -> leave, and list
 *                    Could be a generated workout that was abandoned, or one
 *                    that was done without ticking. Never guessed.
 */

/** The day set completion was introduced (commit 6e0490e, "set completion persistence"). */
export const COMPLETED_FLAG_DATE = '2026-04-20';
export const USER_TZ = 'America/Chicago';

export interface BackfillSet {
  id: number;
  completed: boolean;
  /** A cardio set with a recorded duration or distance (> 0). */
  measuredCardio?: boolean;
}

export interface BackfillWorkout {
  id: number;
  /** YYYY-MM-DD in the user's timezone. */
  date: string;
  /** ISO timestamp, set only for a workout started live on its own day. */
  startedAt: string | null;
  exerciseCount: number;
  sets: BackfillSet[];
}

export type Verdict = 'already_done' | 'empty' | 'partial' | 'pre_flag' | 'back_dated' | 'confirmed' | 'ambiguous';

export interface WorkoutVerdict {
  id: number;
  date: string;
  verdict: Verdict;
  exerciseCount: number;
  setCount: number;
  tickedCount: number;
  /** Was it started live (has started_at)? */
  live: boolean;
}

export interface BackfillPlan {
  /** Set ids to change from completed = 0 to completed = 1. */
  setIdsToComplete: number[];
  verdicts: WorkoutVerdict[];
  totals: {
    workouts: number;
    sets: number;
    setsAlreadyCompleted: number;
    setsToComplete: number;
    setsLeftUnticked: number;
    /** Of setsToComplete: measured cardio sets inside partial workouts. */
    measuredCardioInPartial: number;
  };
  /** Per verdict: workouts, and the unticked sets in them. */
  byVerdict: Record<Verdict, { workouts: number; untickedSets: number }>;
  /** --performed ids that match no workout. */
  unknownPerformedIds: number[];
}

const VERDICTS: Verdict[] = ['already_done', 'empty', 'partial', 'pre_flag', 'back_dated', 'confirmed', 'ambiguous'];
const TICK_ALL: ReadonlySet<Verdict> = new Set(['pre_flag', 'back_dated', 'confirmed']);

/** Calendar day (YYYY-MM-DD) of an ISO timestamp in the user's timezone; null if unparseable. */
export function localDay(iso: string, timeZone = USER_TZ): string | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
}

export function planBackfill(workouts: BackfillWorkout[], performedIds: number[] = []): BackfillPlan {
  const performed = new Set(performedIds);
  const sorted = [...workouts].sort((a, b) => a.id - b.id);

  const plan: BackfillPlan = {
    setIdsToComplete: [],
    verdicts: [],
    totals: { workouts: sorted.length, sets: 0, setsAlreadyCompleted: 0, setsToComplete: 0, setsLeftUnticked: 0, measuredCardioInPartial: 0 },
    byVerdict: Object.fromEntries(VERDICTS.map((v) => [v, { workouts: 0, untickedSets: 0 }])) as BackfillPlan['byVerdict'],
    unknownPerformedIds: performedIds.filter((id) => !sorted.some((w) => w.id === id)),
  };

  // Walking in id (= insert) order: the latest calendar day on which any
  // EARLIER-inserted workout was started live. A workout dated before that day
  // was created after its own date.
  let latestLiveDaySoFar: string | null = null;

  for (const w of sorted) {
    const unticked = w.sets.filter((s) => !s.completed);
    const ticked = w.sets.length - unticked.length;

    let verdict: Verdict;
    if (w.sets.length === 0) verdict = 'empty';
    else if (unticked.length === 0) verdict = 'already_done';
    else if (performed.has(w.id)) verdict = 'confirmed';
    else if (ticked > 0) verdict = 'partial';
    else if (w.date < COMPLETED_FLAG_DATE) verdict = 'pre_flag';
    else if (!w.startedAt && latestLiveDaySoFar !== null && w.date < latestLiveDaySoFar) verdict = 'back_dated';
    else verdict = 'ambiguous';

    plan.verdicts.push({
      id: w.id,
      date: w.date,
      verdict,
      exerciseCount: w.exerciseCount,
      setCount: w.sets.length,
      tickedCount: ticked,
      live: !!w.startedAt,
    });
    plan.byVerdict[verdict].workouts++;
    plan.byVerdict[verdict].untickedSets += unticked.length;
    plan.totals.sets += w.sets.length;
    plan.totals.setsAlreadyCompleted += ticked;
    let toTick: BackfillSet[] = [];
    if (TICK_ALL.has(verdict)) toTick = unticked;
    else if (verdict === 'partial') {
      toTick = unticked.filter((s) => s.measuredCardio);
      plan.totals.measuredCardioInPartial += toTick.length;
    }
    plan.setIdsToComplete.push(...toTick.map((s) => s.id));
    plan.totals.setsToComplete += toTick.length;
    plan.totals.setsLeftUnticked += unticked.length - toTick.length;

    if (w.startedAt) {
      const day = localDay(w.startedAt);
      if (day && (latestLiveDaySoFar === null || day > latestLiveDaySoFar)) latestLiveDaySoFar = day;
    }
  }
  return plan;
}

/** What --apply writes next to the data, and what --revert reads. Ids and flags only: no weights, no reps. */
export interface BeforeFile {
  kind: 'fitlocal-completed-backfill';
  createdAt: string;
  apiBase: string;
  flagDate: string;
  performedIds: number[];
  /** Every set this run planned to change; each was completed = 0 before. */
  setIds: number[];
}

export function parseBeforeFile(raw: unknown): BeforeFile {
  const f = raw as Partial<BeforeFile> | null;
  if (!f || f.kind !== 'fitlocal-completed-backfill' || !Array.isArray(f.setIds) || !f.setIds.every((n) => Number.isInteger(n))) {
    throw new Error('not a completed-backfill before-file');
  }
  return f as BeforeFile;
}

export interface RevertPlan {
  /** Sets the backfill ticked that are still ticked: untick these. */
  setIdsToUntick: number[];
  /** Already unticked again (by hand or an earlier revert): nothing to do. */
  alreadyUnticked: number[];
  /** In the before-file but no longer on the server (set or workout deleted). */
  missing: number[];
}

export function planRevert(before: BeforeFile, current: BackfillWorkout[]): RevertPlan {
  const now = new Map<number, boolean>();
  for (const w of current) for (const s of w.sets) now.set(s.id, s.completed);
  const plan: RevertPlan = { setIdsToUntick: [], alreadyUnticked: [], missing: [] };
  for (const id of before.setIds) {
    const state = now.get(id);
    if (state === undefined) plan.missing.push(id);
    else if (state) plan.setIdsToUntick.push(id);
    else plan.alreadyUnticked.push(id);
  }
  return plan;
}

/** "id | date | exercises | sets" rows: structure only, never weights or reps. */
export function formatVerdictRow(v: WorkoutVerdict): string {
  return `${v.id} | ${v.date} | ${v.exerciseCount} exercises | ${v.tickedCount}/${v.setCount} sets ticked | ${v.live ? 'started live' : 'no live session'}`;
}

/** Parse "12,15, 20" into ids; throws on anything that is not a positive integer. */
export function parseIdList(raw: string): number[] {
  return raw.split(',').map((part) => {
    const n = Number(part.trim());
    if (!Number.isInteger(n) || n <= 0) throw new Error(`not a workout id: "${part.trim()}"`);
    return n;
  });
}
