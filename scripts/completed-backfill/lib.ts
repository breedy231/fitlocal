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
 * The rule, per workout, looking only at its unticked sets. "Ticked by the
 * lifter" excludes sets ticked by Apple ingest (source apple_health / an
 * external id): those are ticked by the server whatever the lifter did, so
 * they say nothing about whether the rest of the workout was ticked honestly.
 *
 *   1. already_done  every set is ticked                     -> nothing to do
 *   2. partial       at least one set ticked by the lifter   -> leave the rest
 *                    The lifter was ticking sets in this workout, so an
 *                    unticked one is a set that was not done. This is the
 *                    exact case the filter exists for.
 *                    Unticked CARDIO sets in such a workout are the one grey
 *                    area (cardio is often done without tapping the check, and
 *                    the log page stores its minutes in `reps`, so there is no
 *                    reliable "it was measured" signal). They are never ticked
 *                    automatically: they are listed, and --performed-cardio
 *                    <workout ids> ticks them once the owner confirms.
 *   3. pre_flag      no lifter tick, dated before the flag   -> tick all
 *                    existed (COMPLETED_FLAG_DATE)
 *                    Ticks could not be stored yet, so "unticked" carries no
 *                    information; these are imports and old-app sessions.
 *   4. back_dated    no lifter tick, never live (no started_at), and provably
 *                    created AFTER its own date               -> tick all
 *                    Proof: a workout with a lower id (so inserted earlier)
 *                    has a started_at on a later calendar day. Nobody plans a
 *                    workout for a day that has already passed: it is a
 *                    back-log of something that happened.
 *   5. confirmed     listed with --performed by the owner     -> tick all
 *   6. ambiguous     no lifter tick, none of the above        -> leave, and list
 *                    Could be a generated workout that was abandoned, or one
 *                    that was done without ticking. Never guessed.
 */

/** The day set completion was introduced (commit 6e0490e, "set completion persistence"). */
export const COMPLETED_FLAG_DATE = '2026-04-20';
export const USER_TZ = 'America/Chicago';

export interface BackfillSet {
  id: number;
  completed: boolean;
  /** Ticked by Apple ingest, not by the lifter (source 'apple_health' or an external id). */
  apple?: boolean;
  /** Belongs to a cardio exercise. */
  cardio?: boolean;
  /** A cardio set with a recorded duration or distance (> 0). A hint for the owner only. */
  measuredCardio?: boolean;
}

export interface BackfillWorkout {
  id: number;
  /** YYYY-MM-DD in the user's timezone. */
  date: string;
  /** ISO timestamp, set only for a workout started live on its own day. */
  startedAt: string | null;
  endedAt: string | null;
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
  /** Every ticked set, Apple-ingested ones included. */
  tickedCount: number;
  /** Ticked sets that are not Apple-ingested: what the partial rule looks at. */
  tickedByLifter: number;
  /** Was it started live (has started_at)? */
  live: boolean;
}

/**
 * One workout's writes. `startedAt` / `endedAt` are the values to PRESERVE:
 * PUT /sets/:id is also the live log's heartbeat and can rewrite ended_at, so
 * the engine puts these back and verifies them after the workout's sets.
 */
export interface WorkoutChange {
  workoutId: number;
  date: string;
  startedAt: string | null;
  endedAt: string | null;
  setIds: number[];
}

export interface CardioReviewRow {
  id: number;
  date: string;
  untickedCardio: number;
  withRecordedDurationOrDistance: number;
  tickedCount: number;
  setCount: number;
  live: boolean;
}

export interface BackfillPlan {
  /** Per workout, in id order. */
  changes: WorkoutChange[];
  /** Flat list of every set id to change from completed = 0 to completed = 1. */
  setIdsToComplete: number[];
  verdicts: WorkoutVerdict[];
  /** Partly ticked workouts that still have unticked cardio: the owner's call (--performed-cardio). */
  cardioReview: CardioReviewRow[];
  totals: {
    workouts: number;
    sets: number;
    setsAlreadyCompleted: number;
    setsToComplete: number;
    setsLeftUnticked: number;
    /** Of setsToComplete: cardio sets ticked because of --performed-cardio. */
    cardioConfirmed: number;
    /** Workouts in `changes` that have a started_at (their ended_at must be preserved). */
    liveWorkoutsTouched: number;
    /** Of those: started_at set and ended_at NULL. */
    liveOpenEndedTouched: number;
  };
  /** Per verdict: workouts, and the unticked sets in them. */
  byVerdict: Record<Verdict, { workouts: number; untickedSets: number }>;
  /** --performed / --performed-cardio ids that match no workout. */
  unknownIds: number[];
}

export interface PlanOptions {
  /** Workouts the owner confirms were fully performed: tick every unticked set. */
  performedIds?: number[];
  /** Workouts whose unticked CARDIO sets the owner confirms were performed. */
  performedCardioIds?: number[];
}

const VERDICTS: Verdict[] = ['already_done', 'empty', 'partial', 'pre_flag', 'back_dated', 'confirmed', 'ambiguous'];
const TICK_ALL: ReadonlySet<Verdict> = new Set(['pre_flag', 'back_dated', 'confirmed']);

/** Calendar day (YYYY-MM-DD) of an ISO timestamp in the user's timezone; null if unparseable. */
export function localDay(iso: string, timeZone = USER_TZ): string | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
}

export function planBackfill(workouts: BackfillWorkout[], options: PlanOptions = {}): BackfillPlan {
  const performedIds = options.performedIds ?? [];
  const performedCardioIds = options.performedCardioIds ?? [];
  const performed = new Set(performedIds);
  const performedCardio = new Set(performedCardioIds);
  const sorted = [...workouts].sort((a, b) => a.id - b.id);
  const known = new Set(sorted.map((w) => w.id));

  const plan: BackfillPlan = {
    changes: [],
    setIdsToComplete: [],
    verdicts: [],
    cardioReview: [],
    totals: {
      workouts: sorted.length, sets: 0, setsAlreadyCompleted: 0, setsToComplete: 0, setsLeftUnticked: 0,
      cardioConfirmed: 0, liveWorkoutsTouched: 0, liveOpenEndedTouched: 0,
    },
    byVerdict: Object.fromEntries(VERDICTS.map((v) => [v, { workouts: 0, untickedSets: 0 }])) as BackfillPlan['byVerdict'],
    unknownIds: [...performedIds, ...performedCardioIds].filter((id) => !known.has(id)),
  };

  // Walking in id (= insert) order: the latest calendar day on which any
  // EARLIER-inserted workout was started live. A workout dated before that day
  // was created after its own date.
  let latestLiveDaySoFar: string | null = null;

  for (const w of sorted) {
    const unticked = w.sets.filter((s) => !s.completed);
    const ticked = w.sets.length - unticked.length;
    const tickedByLifter = w.sets.filter((s) => s.completed && !s.apple).length;
    const live = !!w.startedAt;

    let verdict: Verdict;
    if (w.sets.length === 0) verdict = 'empty';
    else if (unticked.length === 0) verdict = 'already_done';
    else if (performed.has(w.id)) verdict = 'confirmed';
    else if (tickedByLifter > 0) verdict = 'partial';
    else if (w.date < COMPLETED_FLAG_DATE) verdict = 'pre_flag';
    else if (!live && latestLiveDaySoFar !== null && w.date < latestLiveDaySoFar) verdict = 'back_dated';
    else verdict = 'ambiguous';

    plan.verdicts.push({
      id: w.id, date: w.date, verdict, exerciseCount: w.exerciseCount,
      setCount: w.sets.length, tickedCount: ticked, tickedByLifter, live,
    });
    plan.byVerdict[verdict].workouts++;
    plan.byVerdict[verdict].untickedSets += unticked.length;
    plan.totals.sets += w.sets.length;
    plan.totals.setsAlreadyCompleted += ticked;

    let toTick: BackfillSet[] = [];
    if (TICK_ALL.has(verdict)) {
      toTick = unticked;
    } else if (verdict === 'partial' || verdict === 'ambiguous') {
      const untickedCardio = unticked.filter((s) => s.cardio);
      if (performedCardio.has(w.id)) {
        toTick = untickedCardio;
        plan.totals.cardioConfirmed += toTick.length;
      } else if (verdict === 'partial' && untickedCardio.length > 0) {
        plan.cardioReview.push({
          id: w.id,
          date: w.date,
          untickedCardio: untickedCardio.length,
          withRecordedDurationOrDistance: untickedCardio.filter((s) => s.measuredCardio).length,
          tickedCount: ticked,
          setCount: w.sets.length,
          live,
        });
      }
    }

    if (toTick.length > 0) {
      plan.changes.push({ workoutId: w.id, date: w.date, startedAt: w.startedAt, endedAt: w.endedAt, setIds: toTick.map((s) => s.id) });
      plan.setIdsToComplete.push(...toTick.map((s) => s.id));
      if (live) {
        plan.totals.liveWorkoutsTouched++;
        if (w.endedAt === null) plan.totals.liveOpenEndedTouched++;
      }
    }
    plan.totals.setsToComplete += toTick.length;
    plan.totals.setsLeftUnticked += unticked.length - toTick.length;

    if (w.startedAt) {
      const day = localDay(w.startedAt);
      if (day && (latestLiveDaySoFar === null || day > latestLiveDaySoFar)) latestLiveDaySoFar = day;
    }
  }
  return plan;
}

/**
 * What --apply writes before it changes anything, and what --resume and
 * --revert read. Ids, flags and workout timestamps only: no weights, no reps.
 */
export interface BeforeFile {
  kind: 'fitlocal-completed-backfill';
  version: 2;
  createdAt: string;
  apiBase: string;
  flagDate: string;
  performedIds: number[];
  performedCardioIds: number[];
  /** Every workout the run planned to touch, with its timestamps BEFORE the run. Each listed set was completed = 0. */
  workouts: { id: number; startedAt: string | null; endedAt: string | null; setIds: number[] }[];
}

export function toBeforeFile(
  plan: BackfillPlan,
  meta: { apiBase: string; createdAt: string; performedIds: number[]; performedCardioIds: number[] },
): BeforeFile {
  return {
    kind: 'fitlocal-completed-backfill',
    version: 2,
    createdAt: meta.createdAt,
    apiBase: meta.apiBase,
    flagDate: COMPLETED_FLAG_DATE,
    performedIds: meta.performedIds,
    performedCardioIds: meta.performedCardioIds,
    workouts: plan.changes.map((c) => ({ id: c.workoutId, startedAt: c.startedAt, endedAt: c.endedAt, setIds: c.setIds })),
  };
}

const isNullableString = (v: unknown) => v === null || typeof v === 'string';

export function parseBeforeFile(raw: unknown): BeforeFile {
  const f = raw as Partial<BeforeFile> | null;
  const ok =
    !!f && !Array.isArray(f) && f.kind === 'fitlocal-completed-backfill' && f.version === 2 && Array.isArray(f.workouts) &&
    f.workouts.every((w) =>
      !!w && Number.isInteger(w.id) && isNullableString(w.startedAt) && isNullableString(w.endedAt) &&
      Array.isArray(w.setIds) && w.setIds.every((n) => Number.isInteger(n)));
  if (!ok) throw new Error('not a completed-backfill before-file (version 2)');
  return f as BeforeFile;
}

export const beforeFileSetCount = (f: BeforeFile) => f.workouts.reduce((n, w) => n + w.setIds.length, 0);

export interface ResumePlan {
  /**
   * Per recorded workout that still needs work: the recorded sets that are
   * still unticked, and the ORIGINAL timestamps to put back. A workout whose
   * sets are all ticked but whose ended_at differs from the file is included
   * with no set ids, so its ended_at is restored.
   */
  changes: WorkoutChange[];
  /** Recorded sets that are already ticked. */
  alreadyDone: number;
  /** Recorded sets (or whole workouts) no longer on the server. */
  missingSetIds: number[];
}

export function planResume(before: BeforeFile, current: BackfillWorkout[]): ResumePlan {
  const byId = new Map(current.map((w) => [w.id, w]));
  const plan: ResumePlan = { changes: [], alreadyDone: 0, missingSetIds: [] };
  for (const rec of before.workouts) {
    const now = byId.get(rec.id);
    if (!now) {
      plan.missingSetIds.push(...rec.setIds);
      continue;
    }
    const state = new Map(now.sets.map((s) => [s.id, s.completed]));
    const todo: number[] = [];
    for (const id of rec.setIds) {
      const done = state.get(id);
      if (done === undefined) plan.missingSetIds.push(id);
      else if (done) plan.alreadyDone++;
      else todo.push(id);
    }
    if (todo.length > 0 || now.endedAt !== rec.endedAt) {
      plan.changes.push({ workoutId: rec.id, date: now.date, startedAt: rec.startedAt, endedAt: rec.endedAt, setIds: todo });
    }
  }
  return plan;
}

export interface RevertPlan {
  /** Per workout: sets the backfill ticked that are still ticked, and the timestamps as they are NOW (to keep). */
  changes: WorkoutChange[];
  /** Already unticked again (by hand or an earlier revert): nothing to do. */
  alreadyUnticked: number[];
  /** In the before-file but no longer on the server (set or workout deleted). */
  missingSetIds: number[];
}

export function planRevert(before: BeforeFile, current: BackfillWorkout[]): RevertPlan {
  const byId = new Map(current.map((w) => [w.id, w]));
  const plan: RevertPlan = { changes: [], alreadyUnticked: [], missingSetIds: [] };
  for (const rec of before.workouts) {
    const now = byId.get(rec.id);
    if (!now) {
      plan.missingSetIds.push(...rec.setIds);
      continue;
    }
    const state = new Map(now.sets.map((s) => [s.id, s.completed]));
    const todo: number[] = [];
    for (const id of rec.setIds) {
      const done = state.get(id);
      if (done === undefined) plan.missingSetIds.push(id);
      else if (done) todo.push(id);
      else plan.alreadyUnticked.push(id);
    }
    if (todo.length > 0) {
      plan.changes.push({ workoutId: rec.id, date: now.date, startedAt: now.startedAt, endedAt: now.endedAt, setIds: todo });
    }
  }
  return plan;
}

/** Shape of GET /workouts/:id that the backfill reads. */
export interface ApiWorkoutDetail {
  date: string;
  startedAt?: string | null;
  endedAt?: string | null;
  exercises?: {
    exercise?: { name?: string | null } | null;
    sets?: {
      id: number;
      completed?: boolean | null;
      durationSeconds?: number | null;
      distanceMeters?: number | null;
      source?: string | null;
      externalId?: string | null;
    }[];
  }[];
}

// Same source as CARDIO_PATTERN in packages/shared/src/cardio.ts, imported by
// relative path because scripts/ cannot resolve the ESM-only fitlocal-shared.
import { CARDIO_PATTERN } from '../../packages/shared/src/cardio.js';

/** Keep only what the rules need: ids, flags, timestamps. Weights and reps are dropped here. */
export function toBackfillWorkout(id: number, detail: ApiWorkoutDetail): BackfillWorkout {
  const exercises = Array.isArray(detail.exercises) ? detail.exercises : [];
  return {
    id,
    date: detail.date,
    startedAt: detail.startedAt ?? null,
    endedAt: detail.endedAt ?? null,
    exerciseCount: exercises.length,
    sets: exercises.flatMap((e) => {
      const cardio = CARDIO_PATTERN.test(e.exercise?.name ?? '');
      return (e.sets ?? []).map((s) => ({
        id: s.id,
        completed: !!s.completed,
        apple: s.source === 'apple_health' || s.externalId != null,
        cardio,
        measuredCardio: cardio && ((s.durationSeconds ?? 0) > 0 || (s.distanceMeters ?? 0) > 0),
      }));
    }),
  };
}

/** "id | date | exercises | sets" rows: structure only, never weights or reps. */
export function formatVerdictRow(v: WorkoutVerdict): string {
  return `${v.id} | ${v.date} | ${v.exerciseCount} exercises | ${v.tickedCount}/${v.setCount} sets ticked | ${v.live ? 'started live' : 'no live session'}`;
}

export function formatCardioRow(r: CardioReviewRow): string {
  return `${r.id} | ${r.date} | ${r.untickedCardio} unticked cardio (${r.withRecordedDurationOrDistance} with a recorded duration/distance) | ${r.tickedCount}/${r.setCount} sets ticked | ${r.live ? 'started live' : 'no live session'}`;
}

/** Parse "12,15, 20" into ids; throws on anything that is not a positive integer. */
export function parseIdList(raw: string): number[] {
  return raw.split(',').map((part) => {
    const n = Number(part.trim());
    if (!Number.isInteger(n) || n <= 0) throw new Error(`not a workout id: "${part.trim()}"`);
    return n;
  });
}
