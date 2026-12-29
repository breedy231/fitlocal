<script lang="ts">
  import { api, getApiBase, getAuthHeaders, isNetworkError } from '$lib/api';
  import { invalidateAfterMutation } from '$lib/api-cache.svelte';
  import { showToast } from '$lib/toast';
  import { downloadBlob } from '$lib/download';
  import type { Routine, RoutineCreateResponse } from 'fitlocal-shared';

  let routines: Routine[] = $state([]);
  let loading = $state(true);

  // New routine form
  let showForm = $state(false);
  let newName = $state('');
  let newText = $state('');
  let creating = $state(false);

  // JSON import
  let importing = $state(false);
  let importResult = $state('');
  const textPlaceholder =
    'Paste exercises, one per line:\n\nBench Press\n3x12 Dumbbell Row\nLateral Raise 3x15\nBicep Curl';

  async function loadRoutines() {
    loading = true;
    try {
      routines = await api<Routine[]>('/routines');
    } catch {
      showToast('Failed to load routines', 'error');
    } finally {
      loading = false;
    }
  }

  async function createRoutine() {
    if (!newName.trim() || !newText.trim()) return;
    creating = true;
    try {
      const result = await api<RoutineCreateResponse>('/routines', {
        method: 'POST',
        body: JSON.stringify({ name: newName.trim(), text: newText.trim() }),
      });
      showToast(`Created routine — ${result.matched} matched, ${result.unmatched} unmatched`, 'success');
      showForm = false;
      newName = '';
      newText = '';
      await loadRoutines();
    } catch (e: any) {
      showToast(e.message || 'Failed to create routine', 'error');
    } finally {
      creating = false;
    }
  }

  async function deleteRoutine(id: number, name: string) {
    if (!confirm(`Delete "${name}"? This cannot be undone.`)) return;
    try {
      await api(`/routines/${id}`, { method: 'DELETE' });
      routines = routines.filter(r => r.id !== id);
      showToast('Routine deleted', 'success');
    } catch {
      showToast('Failed to delete routine', 'error');
    }
  }

  async function exportRoutine(id: number, name: string) {
    try {
      const data = await api(`/routines/${id}/export`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      downloadBlob(blob, `${name.replace(/[^a-zA-Z0-9]/g, '_')}.json`);
      showToast('Routine exported', 'success');
    } catch {
      showToast('Failed to export routine', 'error');
    }
  }

  async function handleJsonImport(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    importing = true;
    importResult = '';
    try {
      let data: unknown;
      try {
        data = JSON.parse(await file.text());
      } catch (parseErr) {
        throw new Error('That file is not valid JSON', { cause: parseErr });
      }
      // Not api(): it reports only the status code, and the server's 400
      // message (e.g. "this looks like a program file") is what the user needs.
      const res = await fetch(`${getApiBase()}/routines/import-json`, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify(data),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const detail = Array.isArray(body?.details) ? `: ${body.details[0]}` : '';
        throw new Error(body?.error ? `${body.error}${detail}` : `Import failed (HTTP ${res.status})`);
      }
      const result: { id: number; name: string; exercisesImported: number } = await res.json();
      importResult = `Imported "${result.name}" — ${result.exercisesImported} exercises`;
      showToast(importResult, 'success');
      // The raw fetch above skips api()'s cache clearing; do it here so the
      // reload below (and the service worker) can't serve the pre-import list.
      invalidateAfterMutation('/routines/import-json');
      await loadRoutines();
    } catch (err: any) {
      importResult = isNetworkError(err) ? "Can't reach the server. Try again." : (err.message || 'Import failed');
      showToast(importResult, 'error');
    } finally {
      importing = false;
      input.value = '';
    }
  }

  $effect(() => { loadRoutines(); });
</script>

<div class="p-4 max-w-lg md:max-w-2xl mx-auto">
  <div class="flex items-center justify-between mb-6 pr-12 md:pr-0">
    <h1 class="text-2xl font-bold">Routines</h1>
    <button
      onclick={() => showForm = !showForm}
      class="px-4 py-2 rounded-xl text-sm font-medium transition-colors {showForm ? 'bg-neutral-700 text-neutral-300' : 'bg-green-500/20 text-green-400 hover:bg-green-500/30'}"
    >
      {showForm ? 'Cancel' : '+ New Routine'}
    </button>
  </div>

  {#if showForm}
    <div class="rounded-xl p-4 mb-6 space-y-3" style="background-color: #1a1a1a;">
      <input
        type="text"
        placeholder="Routine name (e.g. Trainer Upper Day)"
        bind:value={newName}
        class="w-full px-3 py-2 rounded-lg bg-neutral-800 text-white text-sm placeholder-neutral-500 border border-neutral-700 focus:outline-none focus:border-green-500"
      />
      <textarea
        placeholder={textPlaceholder}
        bind:value={newText}
        rows="8"
        class="w-full px-3 py-2 rounded-lg bg-neutral-800 text-white text-sm placeholder-neutral-500 border border-neutral-700 focus:outline-none focus:border-green-500 resize-none font-mono"
      ></textarea>
      <p class="text-xs text-neutral-500">
        Optionally prefix or suffix with sets x reps (e.g. "3x10 Bench Press"). Defaults to 3x10 if omitted.
      </p>
      <button
        onclick={createRoutine}
        disabled={creating || !newName.trim() || !newText.trim()}
        class="w-full py-3 rounded-xl font-semibold disabled:opacity-50 transition-colors"
        style="background-color: #22c55e; color: #0f0f0f;"
      >
        {creating ? 'Creating...' : 'Create Routine'}
      </button>
    </div>
  {/if}

  <div class="rounded-xl p-4 mb-6" style="background-color: #1a1a1a;">
    <h2 class="font-medium mb-2">Import Routine</h2>
    <p class="text-sm text-neutral-400 mb-3">Upload a routine JSON file exported from here</p>
    <label class="block cursor-pointer relative focus-within:ring-2 focus-within:ring-green-500 rounded-lg">
      <div class="py-3 px-4 rounded-lg bg-neutral-800 text-center text-neutral-300 min-h-[48px] flex items-center justify-center text-sm">
        {#if importing}
          <div class="w-4 h-4 border-2 border-green-500 border-t-transparent rounded-full animate-spin mr-2"></div>
          Importing...
        {:else}
          Import JSON
        {/if}
      </div>
      <input type="file" accept=".json" onchange={handleJsonImport} class="sr-only" disabled={importing} />
    </label>
    {#if importResult && !importing}
      <p class="text-sm mt-2 {importResult.startsWith('Imported') ? 'text-green-400' : 'text-red-400'}">
        {importResult}
      </p>
    {/if}
  </div>

  {#if loading}
    <div class="flex justify-center py-12">
      <div class="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin"></div>
    </div>
  {:else if routines.length === 0}
    <div class="text-center py-12">
      <p class="text-neutral-400 mb-2">No routines yet</p>
      <p class="text-sm text-neutral-600">Create one from a text message or exercise list from your trainer</p>
    </div>
  {:else}
    <div class="space-y-3">
      {#each routines as routine}
        <div class="rounded-xl p-4 relative" style="background-color: #1a1a1a;">
          <button
            onclick={() => deleteRoutine(routine.id, routine.name)}
            class="absolute top-1 right-1 w-11 h-11 rounded-lg flex items-center justify-center text-neutral-600 hover:text-red-400 hover:bg-neutral-800 transition-colors"
            title="Delete routine"
            aria-label="Delete {routine.name}"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path>
            </svg>
          </button>
          <button
            onclick={() => exportRoutine(routine.id, routine.name)}
            class="absolute top-1 right-14 w-11 h-11 rounded-lg flex items-center justify-center text-neutral-600 hover:text-blue-400 hover:bg-neutral-800 transition-colors"
            title="Export as JSON"
            aria-label="Export {routine.name} as JSON"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"></path>
            </svg>
          </button>
          <h3 class="font-medium mb-1 pr-28">{routine.name}</h3>
          <p class="text-sm text-neutral-400">
            {routine.exercises.length} exercises
            <span class="text-neutral-600 ml-1">
              ({routine.exercises.filter(e => e.exerciseId != null).length} matched)
            </span>
          </p>
          <div class="mt-2 text-xs text-neutral-500 space-y-0.5">
            {#each routine.exercises.slice(0, 5) as ex}
              <div class="flex items-center gap-1">
                {#if ex.exerciseId}
                  <span class="text-green-500/60">&#x2713;</span>
                {:else}
                  <span class="text-amber-500/60">?</span>
                {/if}
                {ex.exerciseName}
                <span class="text-neutral-600">{ex.targetSets}x{ex.targetReps}</span>
              </div>
            {/each}
            {#if routine.exercises.length > 5}
              <div class="text-neutral-600">+{routine.exercises.length - 5} more</div>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  {/if}

  <p class="text-center text-sm text-neutral-600 mt-6">
    <a href="/generate" class="hover:text-green-400">&larr; Back to Generate</a>
  </p>
</div>
