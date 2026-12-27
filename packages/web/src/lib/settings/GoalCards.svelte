<script lang="ts">
  import { api } from '$lib/api';
  import { addDaysStr, toLocalDateStr } from '$lib/dates';
  import { cachedGet, invalidateAfterMutation } from '$lib/api-cache.svelte';
  import { showToast } from '$lib/toast';
  import { untrack } from 'svelte';
  import type { UserGoals, TrainingModeStatus } from 'fitlocal-shared';
  import { CUT_FORM_KEYS, cutFormFrom, cutGoalsError, cutPatchFromStart, type CutForm } from '$lib/cut-goal-form';
  import { GOAL_CHOICES, choiceFromGoal, goalModePayload, goalModeStatusText, type GoalChoice } from '$lib/goal-mode';

  const goalsCache = cachedGet<UserGoals>('/goals');
  const trainingModeCache = cachedGet<TrainingModeStatus>('/goals/training-mode');

  // Goal mode (#132, spec 29): Off / Lean-out / Cut. Lean-out loses fat and keeps
  // muscle; Cut trains the same but aims for 1-1.5 lb a week and allows running.
  // Can be set ahead of time with a start date; stays off while a re-entry plan runs.
  let goalChoice = $state<GoalChoice>('off');
  let leanoutStart = $state('');
  let leanoutLoaded = $state(false);
  let leanoutSaving = $state(false);

  $effect(() => {
    const g = goalsCache.data;
    if (g && !leanoutLoaded) {
      leanoutLoaded = true;
      goalChoice = choiceFromGoal(g.goalMode);
      leanoutStart = g.goalModeStartDate ?? '';
    }
  });

  const leanoutStatus = $derived(goalModeStatusText(goalsCache.data?.goalMode, trainingModeCache.data ?? null));

  async function saveLeanout() {
    leanoutSaving = true;
    try {
      const choice = goalChoice;
      await api('/goals', {
        method: 'PUT',
        body: JSON.stringify(goalModePayload(choice, leanoutStart)),
      });
      if (choice === 'off') leanoutStart = '';
      invalidateAfterMutation('/goals'); // also clears /leanout-status (relatedPrefixes)
      showToast(choice === 'off' ? 'Goal mode off' : choice === 'cut' ? 'Cut mode saved' : 'Lean-out mode saved', 'success');
    } catch (err: any) {
      showToast(err.message || 'Failed to save', 'error');
    } finally {
      leanoutSaving = false;
    }
  }

  // Cut phase goals. `form` is what the inputs show; `start` is the text each
  // field was last filled from (loaded goals, or what was just saved). Saving
  // sends only the fields whose text differs from `start`, so one target can
  // never clear or change another.
  let goalsLoaded = $state(false);
  let form = $state<CutForm>(cutFormFrom(null));
  let start = $state<CutForm>(cutFormFrom(null));
  let cutSaving = $state(false);

  // bind:value on type="number" holds a number (or null) at runtime, so stringify.
  function formText(): CutForm {
    const out = cutFormFrom(null);
    for (const k of CUT_FORM_KEYS) out[k] = String(form[k] ?? '');
    return out;
  }

  // Whenever goals arrive (an old cached copy first, a fresh one later), refill
  // the fields the user has not touched and move their starting point with them.
  $effect(() => {
    const g = goalsCache.data;
    if (!g) return;
    untrack(() => {
      const fresh = cutFormFrom(g);
      const text = formText();
      for (const k of CUT_FORM_KEYS) {
        if (text[k] === start[k]) {
          form[k] = fresh[k];
          start[k] = fresh[k];
        }
      }
      goalsLoaded = true;
    });
  });

  async function saveCutGoals() {
    if (cutSaving) return;
    const sent = formText();
    // min="0" on the inputs only limits the spinner; this check is the real gate.
    const goalsError = cutGoalsError(sent);
    if (goalsError) {
      showToast(goalsError, 'error');
      return;
    }
    const patch = cutPatchFromStart(sent, start);
    if (Object.keys(patch).length === 0) {
      showToast('Cut goals saved!', 'success');
      return;
    }
    cutSaving = true;
    try {
      await api('/goals', { method: 'PUT', body: JSON.stringify(patch) });
      // What was just saved is the new starting point, so saving again sends nothing.
      for (const k of CUT_FORM_KEYS) start[k] = sent[k];
      invalidateAfterMutation('/goals');
      showToast('Cut goals saved!', 'success');
    } catch (err: any) {
      showToast(err.message || 'Failed to save', 'error');
    } finally {
      cutSaving = false;
    }
  }

  // A cut is "set" when any cut-specific field has a saved value. Maintenance
  // calories and the protein target describe the person, not the cut, so
  // ending a cut keeps them.
  const hasCut = $derived(
    !!(goalsCache.data?.targetCalories || goalsCache.data?.targetWeightKg ||
       goalsCache.data?.cutStartDate || goalsCache.data?.cutEndDate),
  );

  async function endCut() {
    if (!confirm('End the cut? This clears the daily calorie target, goal weight and dates. Maintenance calories and protein target are kept.')) return;
    cutSaving = true;
    try {
      await api('/goals', {
        method: 'PUT',
        body: JSON.stringify({ targetCalories: null, targetWeightKg: null, cutStartDate: null, cutEndDate: null }),
      });
      // The four cleared fields now start from null.
      for (const k of ['targetCal', 'weightLbs', 'startDate', 'endDate'] as const) {
        form[k] = '';
        start[k] = '';
      }
      invalidateAfterMutation('/goals');
      showToast('Cut ended', 'success');
    } catch (err: any) {
      showToast(err.message || 'Failed to end cut', 'error');
    } finally {
      cutSaving = false;
    }
  }

  function setDefaultDates() {
    if (!form.startDate) {
      // Default to next Monday
      const d = new Date();
      const daysUntilMon = (8 - d.getDay()) % 7 || 7;
      d.setDate(d.getDate() + daysUntilMon);
      form.startDate = toLocalDateStr(d);
    }
    if (!form.endDate && form.startDate) {
      // Default to 12 weeks from start
      form.endDate = addDaysStr(form.startDate, 84);
    }
  }
</script>

<!-- Goal mode: Off / Lean-out / Cut -->
<div class="rounded-xl p-4" style="background-color: #1a1a1a;">
  <h2 class="font-medium mb-1">Goal Mode</h2>
  {#if goalChoice === 'cut'}
    <p class="text-sm text-neutral-400 mb-4">Lose 1-1.5 lb a week. Lifts train exactly like lean-out: weights stay heavy, each lift goes up at most once a week, and sets are only cut for poor recovery, not for calories. Running is allowed: the workout aims for 3 runs a week. Re-entry and the injury filter still come first.</p>
  {:else}
    <p class="text-sm text-neutral-400 mb-4">Lean-out: lose fat and keep muscle. Weights stay heavy, each lift goes up at most once a week, cardio is one low-impact block, and sets are only cut for poor recovery, not for calories. Re-entry and the injury filter still come first. Cut is the same training for a faster loss, with running.</p>
  {/if}

  <div class="space-y-3">
    <div class="grid grid-cols-3 gap-2" role="group" aria-label="Goal mode">
      {#each GOAL_CHOICES as choice (choice.value)}
        <button
          aria-pressed={goalChoice === choice.value}
          onclick={() => (goalChoice = choice.value)}
          disabled={leanoutSaving}
          class="py-3 rounded-lg text-sm font-medium min-h-[44px] disabled:opacity-50 {goalChoice === choice.value ? 'bg-green-600 text-white' : 'bg-neutral-800 text-neutral-300'}"
        >{choice.label}</button>
      {/each}
    </div>
    {#if goalChoice !== 'off'}
      <div>
        <label for="leanout-start" class="text-xs text-neutral-500 block mb-1">Start date (blank = now)</label>
        <input
          id="leanout-start"
          type="date"
          bind:value={leanoutStart}
          class="w-full px-3 py-2 rounded-lg bg-neutral-800 text-neutral-200 text-sm border-none outline-none min-h-[44px]"
        />
      </div>
    {/if}
    {#if leanoutStatus}
      <p class="text-sm text-emerald-400">{leanoutStatus}</p>
    {/if}
    <button
      onclick={saveLeanout}
      disabled={leanoutSaving || !leanoutLoaded}
      class="w-full py-3 px-4 rounded-lg bg-green-600 text-white font-medium text-sm min-h-[48px] disabled:opacity-50"
    >
      {leanoutSaving ? 'Saving...' : 'Save goal mode'}
    </button>
  </div>
</div>

<!-- Cut Phase -->
<div class="rounded-xl p-4" style="background-color: #1a1a1a;">
  <h2 class="font-medium mb-3">Cut Phase</h2>
  <p class="text-sm text-neutral-400 mb-4">Set your caloric deficit targets for the cut. These drive the nutrition card on the home page and adjust workout volume automatically.</p>

  <div class="space-y-3">
    <div class="grid grid-cols-2 gap-3">
      <div>
        <label class="text-xs text-neutral-500 block mb-1">Maintenance (cal)</label>
        <input
          type="number"
          min="0"
          bind:value={form.maintenance}
          placeholder="2200"
          class="w-full px-3 py-2 rounded-lg bg-neutral-800 text-neutral-200 text-sm border-none outline-none"
        />
      </div>
      <div>
        <label class="text-xs text-neutral-500 block mb-1">Daily Target (cal)</label>
        <input
          type="number"
          min="0"
          bind:value={form.targetCal}
          placeholder="1800"
          class="w-full px-3 py-2 rounded-lg bg-neutral-800 text-neutral-200 text-sm border-none outline-none"
        />
      </div>
    </div>

    <div class="grid grid-cols-2 gap-3">
      <div>
        <label class="text-xs text-neutral-500 block mb-1">Protein Target (g)</label>
        <input
          type="number"
          min="0"
          bind:value={form.protein}
          placeholder="180"
          class="w-full px-3 py-2 rounded-lg bg-neutral-800 text-neutral-200 text-sm border-none outline-none"
        />
      </div>
      <div>
        <label class="text-xs text-neutral-500 block mb-1">Goal Weight (lbs)</label>
        <input
          type="number"
          min="0"
          bind:value={form.weightLbs}
          placeholder="175"
          class="w-full px-3 py-2 rounded-lg bg-neutral-800 text-neutral-200 text-sm border-none outline-none"
        />
      </div>
    </div>

    <div class="grid grid-cols-2 gap-3">
      <div>
        <label class="text-xs text-neutral-500 block mb-1">Start Date</label>
        <input
          type="date"
          bind:value={form.startDate}
          onfocus={setDefaultDates}
          class="w-full px-3 py-2 rounded-lg bg-neutral-800 text-neutral-200 text-sm border-none outline-none"
        />
      </div>
      <div>
        <label class="text-xs text-neutral-500 block mb-1">End Date</label>
        <input
          type="date"
          bind:value={form.endDate}
          onfocus={setDefaultDates}
          class="w-full px-3 py-2 rounded-lg bg-neutral-800 text-neutral-200 text-sm border-none outline-none"
        />
      </div>
    </div>

    <button
      onclick={saveCutGoals}
      disabled={cutSaving || !goalsLoaded}
      class="w-full py-3 px-4 rounded-lg bg-green-600 text-white font-medium text-sm min-h-[48px] disabled:opacity-50"
    >
      {cutSaving ? 'Saving...' : 'Save Cut Goals'}
    </button>
    {#if hasCut}
      <button
        onclick={endCut}
        disabled={cutSaving}
        class="w-full py-3 px-4 rounded-lg bg-neutral-800 text-red-400 font-medium text-sm min-h-[48px] disabled:opacity-50"
      >
        End cut
      </button>
    {/if}
  </div>
</div>
