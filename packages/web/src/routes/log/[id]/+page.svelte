<script lang="ts">
  import { page } from '$app/state';
  import { api, OfflineError } from '$lib/api';
  import { goto } from '$app/navigation';
  import { onMount, onDestroy, tick } from 'svelte';
  import ExerciseDetail from '$lib/ExerciseDetail.svelte';
  import PlateCalculator from '$lib/PlateCalculator.svelte';
  import { cachedGet } from '$lib/api-cache.svelte';
  import { showToast } from '$lib/toast';
  import type { NutritionData, WorkoutDetail } from 'fitlocal-shared';
  import { isTreadmillName } from '$lib/workout/exercise-kind';

  import RestTimer from '$lib/workout/RestTimer.svelte';
  import ExerciseCard from '$lib/workout/ExerciseCard.svelte';
  import StretchPhase, { type StretchData } from '$lib/workout/StretchPhase.svelte';
  import WorkoutSummary, { type WorkoutSummaryData } from '$lib/workout/WorkoutSummary.svelte';
  import CelebrationOverlay from '$lib/workout/CelebrationOverlay.svelte';
  import AddExerciseSheet from '$lib/workout/AddExerciseSheet.svelte';
  import FinishSheet from '$lib/workout/FinishSheet.svelte';
  import InlineSwapPanel, { type SwapReason } from '$lib/workout/InlineSwapPanel.svelte';
  import { isWorkoutStarted, resolveStartTime, readWarmupDoneAt, writeWarmupDoneAt } from '$lib/workout/session-state';
  import { planFinish, type FinishPlan } from '$lib/workout/unfinished-sets';
  import type { SetData, LogExercise as WorkoutExercise, LogWorkout as Workout } from '$lib/workout/log-types';
  import { kgToLbs, lbsToKg, parseLbsInput, stepWeightKg } from '$lib/workout/weight-units';
  import { readCachedWorkout, writeCachedWorkout, reapplyLocalEdits, initWorkout, createSetSync } from '$lib/workout/workout-cache';
  import { buildSwapRequest, buildAddRequest, newLocalExercise, buildAddSetRequest, insertSet, allSetsDone, sinkCompleted } from '$lib/workout/exercise-ops';
  import { createSwapCandidates, createExerciseHistory, loadAllLastPerformance, fetchLastSets } from '$lib/workout/exercise-lookups.svelte';
  import { persistOnHide, debounce, stampWorkoutEnded, createKeyedTimers } from '$lib/workout/page-lifecycle';
  import { deleteSet, removeUnfinished, completeAndFinish, type FinishDeps } from '$lib/workout/finish-flow';
  import ExerciseGroups from '$lib/workout/ExerciseGroups.svelte';
  import MobilityGroup from '$lib/workout/MobilityGroup.svelte';
  import { splitMobility, isMobilityExercise } from '$lib/workout/mobility-groups';
  import { opensStretchSection, scrollBehaviorFor } from '$lib/workout/stretch-reveal';
  import { isNewPR, planRest, nextSupersetPartner } from '$lib/workout/rest-plan';
  import { isCardioExercise as isCardio, isAllComplete, groupExercises, computeSummary, workoutMuscles, loadStretches } from '$lib/workout/workout-summary';

  let detailExerciseId: number | null = $state(null);
  let addingExercise = $state(false);

  // Inline swap UX state
  let swapInlineExercise: WorkoutExercise | null = $state(null);
  let swapReason: SwapReason | null = $state(null);
  const swapCandidates = createSwapCandidates();

  function openInlineSwap(ex: WorkoutExercise) {
    swapInlineExercise = ex;
    swapReason = null;
    // Exercises swapped or added mid-workout were never prefetched, so load
    // their candidates on demand.
    if (workout) swapCandidates.ensure(workout.exercises, ex.exerciseId);
  }

  function closeInlineSwap() {
    swapInlineExercise = null;
    swapReason = null;
  }

  // Rest timer editor
  let editingRestExercise: WorkoutExercise | null = $state(null);

  // Daily nutrition for post-workout summary
  const nutritionCache = cachedGet<NutritionData>('/goals/daily-nutrition');
  let nutritionData = $derived(nutritionCache.data);
  let plateCalcWeightLbs: number | null = $state(null);
  let plateCalcSet: SetData | null = $state(null);

  // Exercise history (lazy-loaded per exercise)
  const exerciseHistory = createExerciseHistory();

  let workout: Workout | null = $state(null);
  let loading = $state(true);
  let finishing = $state(false);
  let restTimerRef: RestTimer | undefined = $state();

  // Completion tracking
  let startTime = $state(Date.now());
  let showCelebration = $state(false);
  let showPRCelebration = $state(false);
  let prExerciseName = $state('');
  let showSummary = $state(false);
  let hasCelebrated = false;

  // Only strength exercises count toward "all done" (see isAllComplete).
  let allComplete = $derived(workout !== null && isAllComplete((workout as Workout).exercises));

  function vibrate(pattern: number | number[]) {
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(pattern);
  }

  // Watch for all-complete and trigger celebration
  $effect(() => {
    if (allComplete && !hasCelebrated && !showCoolDown && !showSummary) {
      hasCelebrated = true;
      showCelebration = true;
      vibrate([100, 50, 100, 50, 200]);
      setTimeout(() => { showCelebration = false; }, 2000);
    }
  });

  let summaryData: WorkoutSummaryData | null = $state(null);
  let effortRating = $state(5);

  // Stretch state (shared for warm-up and cool-down)
  let stretchPhase: 'warmup' | 'cooldown' | null = $state(null);
  let stretches: StretchData[] = $state([]);

  // Keep old name for the $effect check
  let showCoolDown = $derived(stretchPhase === 'cooldown');

  // Logged stretch / foam-roll moves go in their own collapsed section; the lifts are grouped for superset display.
  let exerciseSplit = $derived(workout ? splitMobility((workout as Workout).exercises) : { mobility: [], working: [] });
  let exerciseGroups = $derived(groupExercises(exerciseSplit.working));
  let stretchSectionOpen = $state(false);

  // After a stretch is added or swapped in: open its section and scroll to its card.
  // The card only renders once the section opens, so wait for the DOM update before scrolling.
  async function revealIfStretch(added: { id: number; exercise?: { name: string } | null }) {
    if (!opensStretchSection(added)) return;
    stretchSectionOpen = true;
    await tick();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scrollToExercise(added.id, 'center', 0, scrollBehaviorFor(reduced));
  }

  async function beginStretchPhase(phase: 'warmup' | 'cooldown') {
    const stretchList = await loadStretches(workoutMuscles(workout?.exercises ?? []), (path) => api<StretchData[]>(path));
    stretches = stretchList;
    stretchPhase = phase;
  }

  // The workout is mirrored to localStorage, and `setSync` tracks sets edited on
  // this device that the server hasn't confirmed yet (see workout-cache.ts).
  const debouncedSave = debounce(saveWorkoutState, 500);
  const setSync = createSetSync((path, init) => api<SetData | undefined>(path, init), debouncedSave.call);
  const markDirty = setSync.mark;
  const saveSet = setSync.save;

  // iOS kills backgrounded PWAs, so a reopen mid-workout must resume, not
  // restart: skip the warm-up and count time from the persisted start.
  // Returns whether the workout was already under way.
  function resumeIfStarted(id: string, w: Workout): boolean {
    const warmupDoneAt = readWarmupDoneAt(id);
    if (!isWorkoutStarted(w.exercises, warmupDoneAt)) return false;
    startTime = resolveStartTime(warmupDoneAt, w.startedAt, Date.now());
    return true;
  }

  onMount(async () => {
    const id = page.params.id!;
    const cached = readCachedWorkout(id);
    try {
      const fresh = await api<Workout>(`/workouts/${id}`);
      let unsynced: SetData[] = [];
      if (fresh?.exercises) {
        // Baselines come from the server copy, before unsynced local edits go back on top.
        setSync.reset({});
        setSync.track(fresh.exercises.flatMap((e) => e.sets));
        if (cached) {
          const reapplied = reapplyLocalEdits(fresh, cached);
          unsynced = reapplied.unsynced;
          setSync.reset(reapplied.stillDirty, setSync.base);
        }
      }
      workout = fresh;
      if (workout?.exercises) {
        writeCachedWorkout(id, workout, setSync.dirty, setSync.base);
        initWorkout(workout);
        // Re-send what the server never got (re-queued if still offline).
        for (const set of unsynced) saveSet(set).catch(() => {});
        // Fetch last performance for each exercise (runs in parallel, non-blocking)
        loadAllLastPerformance(workout.exercises, parseInt(id));
        // Pre-fetch swap candidates for all exercises so inline swap is instant
        swapCandidates.prefetch(workout.exercises);
        if (!resumeIfStarted(id, workout)) await beginStretchPhase('warmup');
      }
    } catch {
      // Try loading from cache if offline
      if (cached) {
        workout = cached.workout;
        setSync.reset(cached.dirty, { ...cached.base });
        // A set with no unsynced edit still holds what the server had when it was cached.
        setSync.track(workout.exercises.flatMap((e) => e.sets).filter((s) => !setSync.isDirty(s)));
        initWorkout(workout);
        resumeIfStarted(id, workout);
        showToast('Loaded from offline cache', 'info');
      } else {
        showToast('Could not load workout — check that the server is running', 'error');
      }
    } finally {
      loading = false;
    }
  });

  // Persist workout state when app goes to background or is about to close
  function saveWorkoutState() {
    // Not page.params.id: a set save can end after this page was left, and then the URL is another page's.
    if (workout) writeCachedWorkout(String(workout.id), workout, setSync.dirty, setSync.base);
  }

  onMount(() => persistOnHide(saveWorkoutState, () => stampWorkoutEnded(page.params.id, workout?.date, api)));

  onDestroy(() => {
    collapseTimers.cancelAll();
    debouncedSave.cancel();
    saveWorkoutState();
  });

  function adjustReps(set: SetData, delta: number) {
    set.reps = Math.max(0, (set.reps ?? 0) + delta);
    markDirty(set);
  }

  function adjustWeightLbs(set: SetData, deltaLbs: number, allowNegative = false) {
    set.weightKg = stepWeightKg(set.weightKg, deltaLbs, allowNegative);
    markDirty(set);
  }

  function updateWeightLbs(set: SetData, lbsStr: string) {
    set.weightKg = parseLbsInput(lbsStr);
    markDirty(set);
  }

  function scrollToExercise(id: number, block: ScrollLogicalPosition, delayMs: number, behavior: ScrollBehavior = 'smooth') {
    setTimeout(() => {
      document.getElementById(`exercise-${id}`)?.scrollIntoView({ behavior, block });
    }, delayMs);
  }

  // Delayed auto-collapse of a finished exercise, keyed by exercise id so
  // un-ticking a set inside the delay calls it off.
  const collapseTimers = createKeyedTimers();

  async function toggleComplete(set: SetData, ex: WorkoutExercise) {
    set.completed = !set.completed;
    if (!set.completed) collapseTimers.cancel(ex.id);
    markDirty(set);
    // Cache locally immediately so state survives app exit
    saveWorkoutState();
    // Persist completion state + set data to API (queued if offline)
    try {
      await saveSet(set);
    } catch {
      showToast('Failed to save set — will retry on finish', 'error');
    }
    if (!set.completed) return;

    // PR detection: this set's weight beats the all-time best (see isNewPR)
    if (isNewPR(set, ex.prWeightKg)) {
      set.isPR = true;
      ex.prWeightKg = set.weightKg;
      prExerciseName = ex.exercise?.name ?? 'Exercise';
      showPRCelebration = true;
      vibrate([100, 30, 100, 30, 100, 30, 200]);
      setTimeout(() => { showPRCelebration = false; }, 2500);
    }

    // Superset auto-cycling: scroll to the partner exercise
    const partner = workout ? nextSupersetPartner(ex, workout.exercises.filter((e) => !isMobilityExercise(e))) : null;
    if (partner) scrollToExercise(partner.id, 'center', 300);

    // Auto-collapse when all sets complete — delay is longer for strength so user can tap RIR
    if (allSetsDone(ex) && workout) {
      collapseTimers.schedule(ex.id, () => {
        ex.expanded = false;
        // Re-order: move completed exercises below incomplete ones (preserve order within each group)
        workout!.exercises = sinkCompleted(workout!.exercises);
        // Scroll to next incomplete exercise
        const nextIncomplete = workout!.exercises.find((e) => !allSetsDone(e) && !isMobilityExercise(e));
        if (nextIncomplete) scrollToExercise(nextIncomplete.id, 'start', 100);
      }, isCardio(ex) ? 600 : 4000);
    }

    // Start rest timer — between sets of same exercise, or between exercises
    const rest = workout ? planRest(ex, workout.exercises) : null;
    if (rest) restTimerRef?.startRest(rest.seconds, rest.label);
  }

  async function swapExercise(ex: WorkoutExercise, alt: { id: number; name: string; primaryMuscles?: string[] | null; restSeconds?: number | null }, reason?: string) {
    const { id: newExerciseId, name: newExerciseName } = alt;
    if (!workout) return;
    try {
      // Last performance of the new exercise pre-fills its reps and weights.
      const lastSets = await fetchLastSets(newExerciseId, workout.id);
      // One atomic request: server creates the exercise + sets and deletes the
      // old exercise in a single transaction, so a dropped signal can't leave
      // a half-swap.
      const newWe = await api<{ id: number; sets: SetData[] }>(`/workouts/${workout.id}/exercises`, {
        method: 'POST',
        body: JSON.stringify(buildSwapRequest(ex, workout.exercises.indexOf(ex), newExerciseId, lastSets, reason)),
      });
      // Replace in local state
      const idx = workout.exercises.indexOf(ex);
      workout.exercises[idx] = newLocalExercise(newWe, newExerciseId, newExerciseName, ex.supersetGroup, alt.primaryMuscles, alt.restSeconds);
      setSync.track(workout.exercises[idx].sets);
      workout.exercises = [...workout.exercises]; // trigger reactivity
      closeInlineSwap();
      showToast('Exercise swapped', 'info');
      revealIfStretch(workout.exercises[idx]);
    } catch (e) {
      // OfflineError: api() already told the user why
      if (!(e instanceof OfflineError)) showToast('Failed to swap exercise', 'error');
    }
  }

  async function addExerciseToWorkout(exerciseId: number, exerciseName: string, primaryMuscles?: string[] | null, restSeconds?: number | null) {
    if (!workout) return;
    try {
      // One atomic request: exercise + 3 default sets.
      const newWe = await api<{ id: number; sets: SetData[] }>(`/workouts/${workout.id}/exercises`, {
        method: 'POST',
        body: JSON.stringify(buildAddRequest(exerciseId, workout.exercises.length)),
      });
      const added = newLocalExercise(newWe, exerciseId, exerciseName, null, primaryMuscles, restSeconds);
      setSync.track(added.sets);
      workout.exercises = [...workout.exercises, added];
      addingExercise = false;
      showToast(`Added ${exerciseName}`, 'info');
      revealIfStretch(added);
    } catch (e) {
      if (!(e instanceof OfflineError)) showToast('Failed to add exercise', 'error');
    }
  }

  async function removeExercise(ex: WorkoutExercise) {
    if (!workout) return;
    try {
      await api(`/workout-exercises/${ex.id}`, { method: 'DELETE' });
      workout.exercises = workout.exercises.filter(e => e.id !== ex.id);
      showToast('Exercise removed', 'info');
    } catch {
      showToast('Failed to remove exercise', 'error');
    }
  }

  async function updateRestSeconds(ex: WorkoutExercise, seconds: number) {
    ex.restSeconds = seconds;
    editingRestExercise = null;
    try {
      await api(`/exercises/${ex.exerciseId}`, { method: 'PUT', body: JSON.stringify({ restSeconds: seconds }) });
    } catch {
      showToast('Failed to save rest time', 'error');
    }
  }

  async function addSet(exercise: WorkoutExercise, isWarmup = false) {
    try {
      const newSet = await api<SetData>('/sets', { method: 'POST', body: JSON.stringify(buildAddSetRequest(exercise, isWarmup)) });
      newSet.completed = false;
      setSync.track([newSet]);
      exercise.sets = insertSet(exercise.sets, newSet, isWarmup);
    } catch (e) {
      if (!(e instanceof OfflineError)) showToast('Failed to add set', 'error');
    }
  }

  const finishDeps: FinishDeps = {
    request: api,
    saveSet,
    markDirty,
    isDirty: setSync.isDirty,
    forgetSet: setSync.forget,
    toastError: (message) => showToast(message, 'error'),
  };

  // Finish Workout: with strength sets still unticked, ask first (see finish-flow.ts).
  let finishPlan: FinishPlan | null = $state(null);

  function currentFinishPlan(): FinishPlan {
    return planFinish((workout?.exercises ?? []).map((ex: WorkoutExercise) => ({ id: ex.id, isCardio: isCardio(ex), isMobility: isMobilityExercise(ex), sets: ex.sets })));
  }

  function requestFinish() {
    if (!workout || finishing) return;
    const plan = currentFinishPlan();
    if (plan.unfinishedSetCount === 0) {
      void finishWorkout('markAll');
    } else {
      finishPlan = plan;
    }
  }

  async function finishWorkout(mode: 'remove' | 'markAll') {
    if (!workout) return;
    finishPlan = null;
    finishing = true;
    try {
      if (mode === 'remove') {
        if (!(await removeUnfinished(workout, currentFinishPlan(), finishDeps))) return;
        saveWorkoutState();
      }
      await completeAndFinish(workout, finishDeps);
      // Load stretches for cool-down
      await beginStretchPhase('cooldown');
    } catch {
      showToast('Failed to save workout — check connection and try again', 'error');
    } finally {
      finishing = false;
    }
  }

  function finishStretchPhase() {
    const phase = stretchPhase;
    stretchPhase = null;
    if (phase === 'warmup') {
      // Warm-up done — start the workout timer now, and remember when so a
      // reopen after an iOS kill resumes instead of restarting the warm-up.
      startTime = Date.now();
      writeWarmupDoneAt(page.params.id!, startTime);
    } else {
      // Cool-down done — show summary
      summaryData = computeSummary(workout?.exercises ?? [], startTime, Date.now());
      showSummary = true;
    }
  }

  async function onDoneSummary() {
    if (workout) {
      await api(`/workouts/${workout.id}`, { method: 'PATCH', body: JSON.stringify({ effortRating }) }).catch(() => {});
    }
    goto('/history');
  }
</script>

{#snippet exerciseItem(ex: WorkoutExercise)}
  <ExerciseCard
    {ex}
    isCardio={isCardio(ex)}
    isTreadmill={isTreadmillName(ex.exercise?.name ?? '')}
    restEditing={editingRestExercise === ex}
    historyState={exerciseHistory.of(ex.exerciseId)}
    {kgToLbs}
    {lbsToKg}
    {adjustReps}
    {adjustWeightLbs}
    {updateWeightLbs}
    onToggleComplete={(set) => toggleComplete(set, ex)}
    onToggleExpanded={() => ex.expanded = !ex.expanded}
    onOpenExerciseDetail={(id) => detailExerciseId = id}
    onEditRest={() => editingRestExercise = editingRestExercise === ex ? null : ex}
    onUpdateRestSeconds={(sec) => updateRestSeconds(ex, sec)}
    onOpenPlateCalc={(set) => { plateCalcWeightLbs = kgToLbs(set.weightKg); plateCalcSet = set; }}
    onToggleHistory={() => exerciseHistory.toggle(ex.exerciseId)}
    onSwap={() => openInlineSwap(ex)}
    onRemove={() => removeExercise(ex)}
    onAddSet={(isWarmup) => addSet(ex, isWarmup)}
    onDeleteSet={(setId) => deleteSet(ex, setId, finishDeps)}
    onSetRir={(rpe) => { for (const s of ex.sets) { s.rpe = rpe; markDirty(s); } }}
    onSetEdited={(set) => markDirty(set)}
  />
  {#if swapInlineExercise === ex}
    <InlineSwapPanel
      reason={swapReason}
      candidates={swapCandidates.of(ex.exerciseId)}
      onReason={(r) => swapReason = r}
      onPick={(alt, reason) => swapExercise(ex, alt, reason)}
      onCancel={closeInlineSwap}
    />
  {/if}
{/snippet}

<div class="px-4 py-4 max-w-lg md:max-w-2xl mx-auto w-full overflow-x-hidden">
  {#if loading}
    <div class="flex justify-center py-12">
      <div class="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin"></div>
    </div>
  {:else if showSummary && summaryData && workout}
    <WorkoutSummary
      summary={summaryData}
      workout={workout as unknown as WorkoutDetail}
      workoutDate={workout.date}
      {nutritionData}
      {effortRating}
      onEffortChange={(r) => effortRating = r}
      onDone={onDoneSummary}
    />
  {:else if stretchPhase !== null}
    <StretchPhase phase={stretchPhase} {stretches} onFinish={finishStretchPhase} onSkip={finishStretchPhase} />
  {:else if workout}
    <div class="flex items-center justify-between mb-6 pr-12 md:pr-0">
      <h1 class="text-2xl font-bold">Workout</h1>
      <span class="text-sm text-neutral-500">{new Date(workout.date + 'T12:00:00').toLocaleDateString()}</span>
    </div>

    <MobilityGroup exercises={exerciseSplit.mobility} bind:open={stretchSectionOpen}>
      {#snippet item(ex: WorkoutExercise)}{@render exerciseItem(ex)}{/snippet}
    </MobilityGroup>

    <ExerciseGroups groups={exerciseGroups}>
      {#snippet item(ex: WorkoutExercise)}{@render exerciseItem(ex)}{/snippet}
    </ExerciseGroups>

    <!-- Add Exercise button -->
    <button
      onclick={() => { vibrate(10); addingExercise = true; }}
      class="w-full min-h-[48px] py-3.5 rounded-xl text-base font-medium text-neutral-300 bg-neutral-800/70 hover:bg-neutral-800 active:bg-neutral-700 transition-colors mb-4 touch-manipulation"
    >
      + Add Exercise
    </button>

    <button
      onclick={() => { vibrate(20); requestFinish(); }}
      disabled={finishing}
      class="w-full font-semibold text-lg py-4 rounded-xl disabled:opacity-50 mb-24 active:opacity-80 transition-opacity touch-manipulation"
      style="background-color: #22c55e; color: #0f0f0f;"
    >
      {finishing ? 'Saving...' : 'Finish Workout'}
    </button>
  {:else}
    <div class="text-center py-12">
      <p class="text-neutral-500">Workout not found</p>
      <a href="/log" class="text-green-400 mt-2 inline-block">← Back</a>
    </div>
  {/if}

  <ExerciseDetail bind:exerciseId={detailExerciseId} />
</div>

{#if finishPlan}
  <FinishSheet
    plan={finishPlan}
    onRemove={() => finishWorkout('remove')}
    onMarkAll={() => finishWorkout('markAll')}
    onClose={() => finishPlan = null}
  />
{/if}

<AddExerciseSheet open={addingExercise} onSelect={addExerciseToWorkout} onClose={() => addingExercise = false} />

{#if plateCalcWeightLbs !== null}
  <PlateCalculator
    weightLbs={plateCalcWeightLbs}
    onclose={() => { plateCalcWeightLbs = null; plateCalcSet = null; }}
    onapply={(lbs) => { if (plateCalcSet) { plateCalcSet.weightKg = lbsToKg(lbs); markDirty(plateCalcSet); } }}
  />
{/if}

<CelebrationOverlay show={showCelebration} variant="all-done" />
<CelebrationOverlay show={showPRCelebration} variant="pr" {prExerciseName} />

<RestTimer bind:this={restTimerRef} />
