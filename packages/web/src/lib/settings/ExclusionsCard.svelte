<script lang="ts">
  import { api } from '$lib/api';
  import { createLatestGuard } from '$lib/latest-request';
  import { loadExerciseNames, parseIdList, type ExerciseName } from '$lib/exercise-names';

  const STORAGE_KEY = 'fitlocal-report-exclusions';

  // `ids` is the stored list and the only thing that gets written. Names are
  // display only, so a lookup that is slow or fails can never shorten the list.
  let ids: number[] = $state(typeof localStorage === 'undefined' ? [] : parseIdList(localStorage.getItem(STORAGE_KEY)));
  let names: Record<number, string> = $state({});
  let namesLoaded = $state(ids.length === 0);

  let exclusionSearch = $state('');
  let exclusionResults: ExerciseName[] = $state([]);
  let searchTimeout: ReturnType<typeof setTimeout> | null = null;
  const searchGuard = createLatestGuard();

  // Names for the ids stored at load time. Loading alone writes nothing.
  // An id the server says is gone (404) is left out of `ids` in memory, and the
  // next add or remove stores the shorter list. Ids added meanwhile aren't in
  // `asked`, so they stay.
  async function loadNames() {
    if (ids.length === 0) return;
    const asked = [...ids];
    const found = await loadExerciseNames(asked);
    const answered = new Set(found.map(e => e.id));
    names = { ...names, ...Object.fromEntries(found.map(e => [e.id, e.name])) };
    ids = ids.filter(id => !asked.includes(id) || answered.has(id));
    namesLoaded = true;
  }

  function saveExclusions() {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  }

  function addExclusion(ex: ExerciseName) {
    if (ids.includes(ex.id)) return;
    names = { ...names, [ex.id]: ex.name };
    ids = [...ids, ex.id];
    saveExclusions();
    // A search still waiting (typed, or sent) must not bring the list back.
    if (searchTimeout) clearTimeout(searchTimeout);
    searchGuard.begin();
    exclusionSearch = '';
    exclusionResults = [];
  }

  function removeExclusion(id: number) {
    ids = ids.filter(x => x !== id);
    saveExclusions();
  }

  async function searchExercises(query: string) {
    const isLatest = searchGuard.begin();
    if (!query.trim()) { exclusionResults = []; return; }
    try {
      const results = await api<ExerciseName[]>(`/exercises/search?q=${encodeURIComponent(query)}`);
      if (isLatest()) exclusionResults = results;
    } catch {
      if (isLatest()) exclusionResults = [];
    }
  }

  // Rows for ids whose name is known; a name arrives with its lookup.
  const rows = $derived(ids.filter(id => names[id] !== undefined).map(id => ({ id, name: names[id] })));

  loadNames();
</script>

<!-- Report Exclusions -->
<div class="rounded-xl p-4" style="background-color: #1a1a1a;">
  <h2 class="font-medium mb-3">Report Exclusions</h2>
  <p class="text-sm text-neutral-400 mb-3">Exclude specific exercises from all report calculations.</p>
  <input
    type="text"
    bind:value={exclusionSearch}
    oninput={(e) => {
      const q = (e.target as HTMLInputElement).value;
      if (searchTimeout) clearTimeout(searchTimeout);
      searchTimeout = setTimeout(() => searchExercises(q), 300);
    }}
    placeholder="Search exercises..."
    class="w-full px-3 py-2 rounded-lg bg-neutral-800 text-neutral-200 text-sm border-none outline-none mb-2"
  />
  {#if exclusionResults.length > 0}
    <div class="rounded-lg bg-neutral-800 mb-3 max-h-40 overflow-y-auto">
      {#each exclusionResults as ex (ex.id)}
        <button
          onclick={() => addExclusion(ex)}
          class="w-full min-h-[44px] text-left px-3 py-2 text-sm text-neutral-300 hover:bg-neutral-700 flex justify-between items-center"
        >
          <span>{ex.name}</span>
          {#if ids.includes(ex.id)}
            <span class="text-xs text-neutral-500">excluded</span>
          {:else}
            <span class="text-xs text-green-400">+ exclude</span>
          {/if}
        </button>
      {/each}
    </div>
  {/if}
  {#if rows.length > 0}
    <div class="space-y-1">
      {#each rows as ex (ex.id)}
        <div class="flex items-center justify-between px-3 py-2 rounded-lg bg-neutral-800">
          <span class="text-sm text-neutral-300">{ex.name}</span>
          <button
            onclick={() => removeExclusion(ex.id)}
            class="min-h-[44px] px-3 text-xs text-red-400 hover:text-red-300"
          >Remove</button>
        </div>
      {/each}
    </div>
  {/if}
  {#if !namesLoaded}
    <p class="text-xs text-neutral-500">Loading…</p>
  {:else if ids.length === 0}
    <p class="text-xs text-neutral-500">No exercises excluded</p>
  {/if}
</div>
