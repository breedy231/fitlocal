<script lang="ts">
  import { getApiBase, getAuthHeaders } from '$lib/api';
  import { invalidateAfterMutation } from '$lib/api-cache.svelte';
  import { goto } from '$app/navigation';
  import ExerciseSearch from '$lib/ExerciseSearch.svelte';
  import { showToast } from '$lib/toast';
  import { isAssistedExercise } from '$lib/workout/weight-units';
  import { buildBacklogRequest, newBacklogKey, saveBacklog } from '$lib/workout/backlog';

  interface LocalSet {
    tempId: number;
    reps: number;
    weightLbs: number;
  }

  interface LocalExercise {
    exerciseId: number;
    name: string;
    sets: LocalSet[];
  }

  let date = $state((() => { const _d = new Date(); return `${_d.getFullYear()}-${String(_d.getMonth()+1).padStart(2,'0')}-${String(_d.getDate()).padStart(2,'0')}`; })());
  let exercises: LocalExercise[] = $state([]);
  let showSearch = $state(false);
  let saving = $state(false);
  let nextTempId = 0;

  function addExercise(exercise: { id: number; name: string }) {
    exercises = [
      ...exercises,
      {
        exerciseId: exercise.id,
        name: exercise.name,
        sets: [{ tempId: nextTempId++, reps: 10, weightLbs: 0 }],
      },
    ];
  }

  function addSet(ex: LocalExercise) {
    const lastSet = ex.sets[ex.sets.length - 1];
    ex.sets = [
      ...ex.sets,
      { tempId: nextTempId++, reps: lastSet?.reps ?? 10, weightLbs: lastSet?.weightLbs ?? 0 },
    ];
  }

  // Assisted lifts only: a 5 lb step in lbs with no floor (no kg round trip), so
  // a first negative weight is one tap from 0. The decimal keypad has no minus key.
  function stepAssistedLbs(set: LocalSet, delta: number) {
    set.weightLbs = Number(set.weightLbs ?? 0) + delta;
  }

  function removeSet(ex: LocalExercise, tempId: number) {
    ex.sets = ex.sets.filter(s => s.tempId !== tempId);
  }

  function removeExercise(exerciseIdx: number) {
    exercises = exercises.filter((_, i) => i !== exerciseIdx);
  }

  // One key per form. If a save's reply is lost and Save is tapped again, the
  // server recognises the key and returns the workout the first attempt stored.
  let clientKey = newBacklogKey();

  async function saveWorkout() {
    if (saving) return;
    if (exercises.length === 0) {
      showToast('Add at least one exercise', 'info');
      return;
    }
    if (exercises.some((ex) => ex.sets.length === 0)) {
      showToast('Every exercise needs at least one set', 'info');
      return;
    }
    saving = true;
    try {
      // One request, one transaction on the server: the workout is saved whole
      // or not at all. Back-logged sets are stored as done, and the workout is
      // never "live" (no heart-rate window, no deploy hold), even dated today.
      const result = await saveBacklog(buildBacklogRequest(date, clientKey, exercises), {
        fetch: (input, init) => fetch(input, init),
        apiBase: getApiBase(),
        headers: getAuthHeaders(),
      });
      switch (result.kind) {
        case 'saved':
        case 'duplicate':
          invalidateAfterMutation('/workouts/backlog');
          clientKey = newBacklogKey();
          if (result.kind === 'duplicate') showToast('Already saved', 'info');
          goto('/history');
          break;
        case 'conflict':
          // An earlier tap did save it; the form was changed afterwards. Do not
          // drop the change silently: open the saved workout so it can be edited.
          invalidateAfterMutation('/workouts/backlog');
          clientKey = newBacklogKey();
          showToast('This workout was already saved before your last changes. Make them here.', 'info');
          goto(`/history/${result.id}/edit`);
          break;
        case 'rejected':
          // Tapping Save again unchanged can never work: say what is wrong.
          showToast(result.message, 'error');
          break;
        case 'unconfirmed':
          showToast('Could not confirm the save. Tap Save again. It will not make a duplicate.', 'error');
          break;
      }
    } finally {
      saving = false;
    }
  }
</script>

<div class="p-4 max-w-lg md:max-w-2xl mx-auto">
  <div class="flex items-center justify-between mb-6">
    <a href="/history" class="text-neutral-400 hover:text-white text-sm">← Back</a>
    <h1 class="text-xl font-bold">Log Workout</h1>
    <div class="w-12"></div>
  </div>

  <!-- Date picker -->
  <div class="mb-6">
    <label class="block text-xs text-neutral-500 uppercase tracking-wider mb-2">Date</label>
    <input
      type="date"
      bind:value={date}
      class="w-full px-4 py-3 rounded-xl text-sm text-white border-none outline-none"
      style="background-color: #1a1a1a; color-scheme: dark;"
    />
  </div>

  <!-- Exercises -->
  {#if exercises.length > 0}
    <div class="space-y-4 mb-6">
      {#each exercises as ex, exIdx}
        {@const assisted = isAssistedExercise(ex.name)}
        <div class="rounded-xl overflow-hidden" style="background-color: #1a1a1a;">
          <div class="p-4 flex justify-between items-center">
            <span class="font-medium text-sm">{ex.name}</span>
            <button
              onclick={() => removeExercise(exIdx)}
              class="w-8 h-8 flex items-center justify-center text-red-400 hover:text-red-300"
              title="Remove exercise"
            >
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path>
              </svg>
            </button>
          </div>

          <div class="px-4 pb-4 space-y-2">
            <!-- Header. Assisted exercises put the weight stepper on its own line per
                 set: two 44px buttons do not fit in the same row at 390px. -->
            <div class="grid {assisted ? 'grid-cols-[1fr_70px_36px]' : 'grid-cols-[1fr_70px_70px_36px]'} gap-2 text-xs text-neutral-500 px-1">
              <span>SET</span>
              <span class="text-center">REPS</span>
              {#if !assisted}<span class="text-center">LBS</span>{/if}
              <span></span>
            </div>

            {#each ex.sets as set, idx}
              <div class="grid {assisted ? 'grid-cols-[1fr_70px_36px]' : 'grid-cols-[1fr_70px_70px_36px]'} gap-2 items-center">
                <span class="text-sm text-neutral-400 pl-1">{idx + 1}</span>
                <input
                  type="number"
                  bind:value={set.reps}
                  class="w-full text-center text-sm py-1.5 rounded bg-neutral-800 text-white border-none outline-none"
                />
                {#if !assisted}
                  <input
                    type="number"
                    bind:value={set.weightLbs}
                    class="w-full text-center text-sm py-1.5 rounded bg-neutral-800 text-white border-none outline-none"
                    step="2.5"
                  />
                {/if}
                <button
                  onclick={() => removeSet(ex, set.tempId)}
                  class="w-8 h-8 rounded flex items-center justify-center text-neutral-600 hover:text-red-400 transition-colors"
                >
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
                  </svg>
                </button>
              </div>
              {#if assisted}
                <div class="grid grid-cols-[32px_44px_1fr_44px] gap-x-2 items-center pl-1">
                  <span class="text-xs text-neutral-500">LBS</span>
                  <button
                    type="button"
                    onclick={() => stepAssistedLbs(set, -5)}
                    class="w-11 h-11 rounded-lg bg-neutral-800 text-neutral-300 flex items-center justify-center text-xl active:bg-neutral-700 shrink-0 touch-manipulation select-none"
                    aria-label="Decrease weight"
                  >−</button>
                  <input
                    type="number"
                    bind:value={set.weightLbs}
                    class="w-full min-w-0 h-11 text-center text-sm rounded bg-neutral-800 text-white border-none outline-none"
                      aria-label="Weight (lbs)"
                    step="2.5"
                    inputmode="decimal"
                  />
                  <button
                    type="button"
                    onclick={() => stepAssistedLbs(set, 5)}
                    class="w-11 h-11 rounded-lg bg-neutral-800 text-neutral-300 flex items-center justify-center text-xl active:bg-neutral-700 shrink-0 touch-manipulation select-none"
                    aria-label="Increase weight"
                  >+</button>
                </div>
              {/if}
            {/each}

            <button
              onclick={() => addSet(ex)}
              class="w-full py-2 rounded-lg text-sm text-neutral-400 bg-neutral-800/50 hover:bg-neutral-800 transition-colors mt-1"
            >
              + Add Set
            </button>
          </div>
        </div>
      {/each}
    </div>
  {:else}
    <div class="rounded-xl p-8 text-center mb-6" style="background-color: #1a1a1a;">
      <p class="text-neutral-500 text-sm">No exercises added yet</p>
    </div>
  {/if}

  <!-- Add exercise button -->
  <button
    onclick={() => showSearch = true}
    class="w-full py-3 rounded-xl text-sm font-medium mb-6 border border-dashed border-neutral-700 text-neutral-400 hover:border-green-500/50 hover:text-green-400 transition-colors"
  >
    + Add Exercise
  </button>

  <!-- Save button -->
  {#if exercises.length > 0}
    <button
      onclick={saveWorkout}
      disabled={saving}
      class="w-full font-semibold text-lg py-4 rounded-xl disabled:opacity-50"
      style="background-color: #22c55e; color: #0f0f0f;"
    >
      {saving ? 'Saving...' : 'Save Workout'}
    </button>
  {/if}

  <ExerciseSearch bind:visible={showSearch} onselect={addExercise} />
</div>
