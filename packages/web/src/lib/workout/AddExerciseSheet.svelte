<script lang="ts">
  import { onDestroy } from 'svelte';
  import { api } from '$lib/api';
  import ExerciseSearchSheet from './ExerciseSearchSheet.svelte';
  import { hideMobilityFromSearch } from './exercise-kind';

  // "Add Exercise" on the log page: the search sheet plus its debounced search.
  interface SearchResult { id: number; name: string; primaryMuscles?: string[]; equipment?: string[]; restSeconds?: number | null }

  interface Props {
    open: boolean;
    onSelect: (exerciseId: number, name: string, primaryMuscles?: string[] | null, restSeconds?: number | null) => void;
    onClose: () => void;
  }

  let { open, onSelect, onClose }: Props = $props();

  let query = $state('');
  let results: SearchResult[] = $state([]);
  let searchTimeout: ReturnType<typeof setTimeout> | null = null;

  // Start every opening from an empty search.
  $effect(() => {
    if (open) { query = ''; results = []; }
  });

  async function search(q: string) {
    if (q.length < 2) { results = []; return; }
    try {
      // Stretches and foam-roll moves are warm-up/cool-down only: hidden unless asked for by name.
      results = hideMobilityFromSearch(await api<SearchResult[]>(`/exercises/search?q=${encodeURIComponent(q)}&mobility=exclude`), q);
    } catch { results = []; }
  }

  function onInput(q: string) {
    query = q;
    if (searchTimeout) clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => search(q), 250);
  }

  function close() {
    query = '';
    results = [];
    onClose();
  }

  onDestroy(() => { if (searchTimeout) clearTimeout(searchTimeout); });
</script>

<ExerciseSearchSheet
  {open}
  title="Add Exercise"
  {query}
  {results}
  suggestions={[]}
  suggestionsLabel=""
  {onInput}
  onSelect={(r) => onSelect(r.id, r.name, r.primaryMuscles, r.restSeconds)}
  onClose={close}
/>
