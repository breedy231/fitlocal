<script lang="ts">
  import { untrack, tick } from 'svelte';
  import { api } from '$lib/api';
  import { cachedGet } from '$lib/api-cache.svelte';
  import { createLatestGuard } from '$lib/latest-request';
  import { appendPage, mergeFirstPage } from '$lib/history-list';
  import CalendarHeatmap from '$lib/CalendarHeatmap.svelte';
  import WorkoutCard from '$lib/workout/WorkoutCard.svelte';
  import SplitsTable from '$lib/workout/SplitsTable.svelte';
  import HrSummary from '$lib/workout/HrSummary.svelte';
  import SourceBadge from '$lib/workout/SourceBadge.svelte';
  import type { WorkoutListItem, WorkoutDetail, CalendarReport } from 'fitlocal-shared';
  import { CARDIO_PATTERN } from 'fitlocal-shared';
  import { kgToLbs } from '$lib/workout/weight-units';

  const workoutCache = cachedGet<WorkoutListItem[]>('/workouts');
  // The full list, fetched by hand when the cache has none (a first load that failed
  // and was retried). `workoutCache.data` wins whenever it is set.
  let recovered: WorkoutListItem[] | null = $state.raw(null);
  let retrying = $state(false);
  // The latest search answer: `items` is null when that search failed. Null = no search shown.
  // `end` is true when the last page that arrived was short: there are no older matches.
  let search = $state.raw<{ term: string; items: WorkoutListItem[] | null; end: boolean } | null>(null);
  // Ids deleted on this page. A list requested before the delete can still arrive after it;
  // the real `api()` also refetches /workouts after a DELETE, but that refetch may be
  // superseded, so deleted rows are filtered out of every list shown.
  let removedIds: Set<number> = $state(new Set());
  const PAGE_SIZE = 50;
  // The full list with older pages added. Null = only the first page (`workoutCache.data` /
  // `recovered`) is loaded. The first page comes from the shared cache; later pages are
  // fetched by hand and kept here.
  let fullList: WorkoutListItem[] | null = $state.raw(null);
  // A later page of the full list came back short: there is nothing older.
  let fullEnded = $state(false);
  // What the box shows: search results when a search was answered, else the full list.
  let workouts = $derived.by(() => {
    const source = search ? (search.items ?? []) : (fullList ?? workoutCache.data ?? recovered ?? []);
    return removedIds.size > 0 ? source.filter(w => !removedIds.has(w.id)) : source;
  });
  // Paging of whatever the box shows (the full list, or the search results).
  let loadingMore = $state(false);
  let moreError = $state(false);
  let hasMore = $derived.by(() => {
    if (search) return search.items !== null && !search.end;
    const first = workoutCache.data ?? recovered;
    return first !== null && first.length >= PAGE_SIZE && !fullEnded;
  });
  const pageGuard = createLatestGuard();
  const jumpGuard = createLatestGuard();
  // The page request on its way, so a second ask joins it (one request at a time).
  let pagePromise: Promise<boolean> | null = null;
  let sentinel: HTMLElement | null = $state(null);
  // The day of a calendar tap that is still loading pages (or stopped on a failed page), so Try again can go on.
  let jumpDate: string | null = null;
  // Full detail (exercises and sets) of the workouts opened so far, by workout id.
  // Kept apart from the list so a new list or search never loses or mixes them up.
  let details: Record<number, WorkoutDetail> = $state({});
  // Ids whose detail is being fetched, or failed on the last try.
  let detailStatus: Record<number, 'loading' | 'error'> = $state({});
  // Counts the full lists received; a detail request answered after a newer list is ignored.
  let listGen = 0;
  let lastList: WorkoutListItem[] | null = null;
  let hasCachedList = $derived(workoutCache.data !== null || recovered !== null);
  let loading = $derived(!search && workoutCache.loading && !hasCachedList);
  // The text the rows on screen were found with (for highlighting); '' when not showing search results.
  let searchTerm = $derived(search && search.items ? search.term : '');
  // The full list never arrived ("not loading and no data": cachedGet doesn't report errors), or the search failed.
  let listError = $derived(search ? search.items === null : !workoutCache.loading && !hasCachedList);
  let expandedId: number | null = $state(null);
  let cardView = $state(false);
  let deleteConfirmId: number | null = $state(null);
  let deleting = $state(false);
  let searchQuery = $state('');
  let searching = $state(false);
  let searchTimeout: ReturnType<typeof setTimeout> | null = null;
  const searchGuard = createLatestGuard();

  // Multi-select edit mode
  let editMode = $state(false);
  let selectedIds: Set<number> = $state(new Set());
  let bulkDeleteConfirm = $state(false);
  // The selected rows that are on screen now. A row hidden by a search (or dropped with the
  // pages a search replaces) stays in `selectedIds`, so clearing the search selects it again,
  // but it is not counted or deleted here.
  let shownSelectedIds = $derived.by(() => {
    const shown = new Set(workouts.map(w => w.id));
    return [...selectedIds].filter(id => shown.has(id));
  });

  // Calendar heatmap
  let calYear = $state(new Date().getFullYear());
  let calMonth = $state(new Date().getMonth() + 1);

  let calendarCache = $derived(cachedGet<CalendarReport>(`/reports/calendar?year=${calYear}&month=${calMonth}`));
  let calendarDays = $derived(calendarCache.data?.days ?? []);

  function onCalendarNavigate(y: number, m: number) {
    calYear = y;
    calMonth = m;
  }

  // Error toast
  let errorMessage = $state('');
  let errorTimeout: ReturnType<typeof setTimeout> | null = null;

  function showError(msg: string) {
    errorMessage = msg;
    if (errorTimeout) clearTimeout(errorTimeout);
    errorTimeout = setTimeout(() => { errorMessage = ''; }, 3000);
  }

  function isCardio(name: string): boolean {
    return CARDIO_PATTERN.test(name);
  }

  function formatDate(dateStr: string): string {
    const d = new Date(dateStr + 'T12:00:00');
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }

  /**
   * Fetch a workout's detail. Does nothing if it is stored or already on its way,
   * unless `force` (a refresh: the stored detail stays on screen until the new one arrives).
   * An answer that comes after a newer list arrived, or for a row deleted meanwhile, is dropped
   * without touching anything: the request that replaced it owns the state.
   */
  async function loadDetail(id: number, force = false) {
    if (!force && (details[id] || detailStatus[id] === 'loading')) return;
    const gen = listGen;
    detailStatus[id] = 'loading';
    try {
      const detail = await api<WorkoutDetail>(`/workouts/${id}`);
      if (gen !== listGen || removedIds.has(id)) return;
      details[id] = detail;
      delete detailStatus[id];
    } catch {
      if (gen !== listGen || removedIds.has(id)) return;
      detailStatus[id] = 'error';
    }
  }

  /** Open a row (from a tap on it or on the calendar) and make sure its detail is loading or loaded. */
  function openRow(id: number) {
    expandedId = id;
    loadDetail(id);
  }

  function toggleExpand(id: number) {
    if (expandedId === id) expandedId = null;
    else openRow(id);
  }

  function toggleSelect(id: number) {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selectedIds = next;
  }

  function toggleEditMode() {
    editMode = !editMode;
    if (!editMode) {
      selectedIds = new Set();
    }
  }

  /** A new full list arrived (a refresh, not the first one on screen): make what hangs off it current. */
  function onListChanged(list: WorkoutListItem[] | null) {
    if (!list || list === lastList) return;
    lastList = list;
    listGen++;
    // A new first page while older pages are loaded: keep those pages under it.
    if (fullList) fullList = mergeFirstPage(list, fullList, PAGE_SIZE);
    // Selected rows that no longer exist (in the full list or the search results) leave the selection.
    const known = new Set([...(fullList ?? list), ...(search?.items ?? [])].map(w => w.id));
    if ([...selectedIds].some(id => !known.has(id))) {
      selectedIds = new Set([...selectedIds].filter(id => known.has(id)));
    }
    // Stored sets may be older than this list: drop them, but keep the open row's on screen
    // while it is asked for again.
    for (const key of Object.keys(details)) {
      const id = Number(key);
      if (id !== expandedId) delete details[id];
    }
    detailStatus = {};
    if (expandedId !== null && !removedIds.has(expandedId)) loadDetail(expandedId, true);
  }

  // Follow the full list each time it changes. Only the list is tracked: a refresh that
  // arrives during a search does not touch the search results (`workouts` shows them).
  $effect(() => {
    const list = workoutCache.data ?? recovered;
    untrack(() => onListChanged(list));
  });

  /** Drop whatever page request, calendar jump or page error belongs to what the box showed before. */
  function cancelPaging() {
    pageGuard.begin();
    jumpGuard.begin();
    jumpDate = null;
    pagePromise = null;
    loadingMore = false;
    moreError = false;
  }

  /** Ask for the workouts matching `term`. Only the newest search may change the page. */
  async function runSearch(term: string) {
    const isLatest = searchGuard.begin();
    cancelPaging();
    searching = true;
    try {
      const items = await api<WorkoutListItem[]>(`/workouts?exerciseName=${encodeURIComponent(term)}`);
      if (!isLatest()) return;
      // A new search starts again from its first page alone; the full list does too when it comes back.
      fullList = null;
      fullEnded = false;
      search = { term, items, end: items.length < PAGE_SIZE };
    } catch {
      if (!isLatest()) return;
      search = { term, items: null, end: true };
    } finally {
      if (isLatest()) searching = false;
    }
  }

  /** Back to the full list: cancel a search waiting on its pause and ignore one already sent. */
  function resetSearch() {
    if (searchTimeout) clearTimeout(searchTimeout);
    searchTimeout = null;
    searchGuard.begin();
    cancelPaging();
    searching = false;
    // Back to the first page alone: older pages loaded before the search are not kept.
    fullList = null;
    fullEnded = false;
    search = null;
  }

  function onSearchInput(value: string) {
    searchQuery = value;
    if (value === '') {
      resetSearch();
      return;
    }
    // The box has moved on: a search already sent for older text must not show its answer
    // while this text waits for its pause.
    searchGuard.begin();
    cancelPaging();
    if (searchTimeout) clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      searchTimeout = null;
      runSearch(value);
    }, 300);
  }

  function clearSearch() {
    searchQuery = '';
    resetSearch();
  }

  /**
   * Load the next page of what the box shows (the full list, or the search results).
   * Resolves true when a page was added. A second call while one is on its way joins it,
   * so there is one request at a time. A failure keeps the rows and sets `moreError`;
   * nothing retries by itself.
   */
  function loadMore(): Promise<boolean> {
    if (pagePromise) return pagePromise;
    if (!hasMore || moreError || searching || searchTimeout) return Promise.resolve(false);
    const isLatest = pageGuard.begin();
    const current = search;
    const base = current ? (current.items ?? []) : (fullList ?? workoutCache.data ?? recovered ?? []);
    // Rows loaded that the server still has: deleted ones are gone from its list too.
    const offset = base.filter(w => !removedIds.has(w.id)).length;
    let path = `/workouts?limit=${PAGE_SIZE}&offset=${offset}`;
    if (current) path += `&exerciseName=${encodeURIComponent(current.term)}`;
    loadingMore = true;
    const mine: Promise<boolean> = (async () => {
      try {
        const page = await api<WorkoutListItem[]>(path);
        if (!isLatest()) return false;
        const end = page.length < PAGE_SIZE;
        if (current) {
          search = { term: current.term, items: appendPage(search?.items ?? [], page), end };
        } else {
          fullList = appendPage(fullList ?? workoutCache.data ?? recovered ?? [], page);
          if (end) fullEnded = true;
        }
        return true;
      } catch {
        if (isLatest()) moreError = true;
        return false;
      } finally {
        if (isLatest()) {
          loadingMore = false;
          pagePromise = null;
        }
      }
    })();
    pagePromise = mine;
    return mine;
  }

  /** "Try again" after a later page failed; a calendar tap that was waiting on it goes on. */
  function retryMore() {
    moreError = false;
    if (jumpDate) onDayTap(jumpDate);
    else loadMore();
  }

  /**
   * A page requested before a delete may skip a row (the server's list got shorter after the
   * offset was chosen): drop it, and the next page asks again with the new count.
   * (A workout deleted on another device can still skip one row; a reload fixes that.)
   */
  function dropPageInFlight() {
    pageGuard.begin();
    pagePromise = null;
    loadingMore = false;
  }

  // Watch the empty marker after the last row; when it comes within about one screen of the
  // viewport, load the next page. Made again after every page and every failure so a marker
  // that is still near the screen asks again (the observer only reports a change).
  $effect(() => {
    // Tracked: the marker, the paging state and the number of rows.
    const el = sentinel;
    void loadingMore; void moreError; void searching; void workouts.length;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      entries => { if (entries.some(e => e.isIntersecting)) loadMore(); },
      { rootMargin: `0px 0px ${window.innerHeight}px 0px` },
    );
    observer.observe(el);
    return () => observer.disconnect();
  });

  /** Open a row from a calendar tap and bring it into view. */
  async function showRow(id: number) {
    openRow(id);
    await tick();
    document.getElementById(`workout-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /**
   * A calendar tap on a day with a workout. When that workout is not loaded yet, clear any
   * search and load older pages one after another until the date is loaded, the last loaded
   * date is before it, or the list ends. A later tap or a search cancels it.
   */
  async function onDayTap(date: string) {
    const shown = workouts.find(w => w.date === date);
    if (shown) {
      jumpGuard.begin();
      jumpDate = null;
      showRow(shown.id);
      return;
    }
    if (search || searchQuery) clearSearch();
    const isCurrent = jumpGuard.begin();
    jumpDate = date;
    try {
      await walkTo(date, isCurrent);
    } finally {
      if (isCurrent() && !moreError) jumpDate = null;
    }
  }

  /** The loop of a calendar tap: one page at a time until `date` is loaded, passed, or the list ends. */
  async function walkTo(date: string, isCurrent: () => boolean) {
    while (isCurrent()) {
      const loaded = (fullList ?? workoutCache.data ?? recovered ?? []).filter(w => !removedIds.has(w.id));
      const hit = loaded.find(w => w.date === date);
      if (hit) {
        showRow(hit.id);
        return;
      }
      const last = loaded[loaded.length - 1];
      if (last && last.date < date) return;
      if (!hasMore) return;
      if (!(await loadMore())) return;
    }
  }

  /** "Try again" in the failed box: repeat the search in the box, or ask for the full list. */
  async function retry() {
    if (search) {
      if (searchTimeout) clearTimeout(searchTimeout);
      searchTimeout = null;
      runSearch(searchQuery);
      return;
    }
    // Asked for directly (not through workoutCache.refresh()) because that gives no sign of
    // when it ended, and the button has to show that it is working. The answer goes to
    // `recovered`, which the page uses while the cache has no list.
    retrying = true;
    try {
      recovered = await api<WorkoutListItem[]>('/workouts');
    } catch {
      // the failed box stays
    } finally {
      retrying = false;
    }
  }

  async function deleteWorkout(id: number) {
    deleting = true;
    try {
      await api(`/workouts/${id}`, { method: 'DELETE' });
      removedIds = new Set([...removedIds, id]);
      dropPageInFlight();
      delete details[id];
      deleteConfirmId = null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      showError(`Failed to delete workout: ${msg}`);
    } finally {
      deleting = false;
    }
  }

  async function bulkDelete() {
    const ids = shownSelectedIds;
    if (ids.length === 0) {
      // Nothing selected is on screen any more (the search changed under the open dialog).
      bulkDeleteConfirm = false;
      return;
    }
    deleting = true;
    try {
      await api('/workouts/bulk', {
        method: 'DELETE',
        body: JSON.stringify({ ids }),
      });
      removedIds = new Set([...removedIds, ...ids]);
      dropPageInFlight();
      for (const id of ids) delete details[id];
      selectedIds = new Set();
      editMode = false;
      bulkDeleteConfirm = false;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      showError(`Failed to delete workouts: ${msg}`);
    } finally {
      deleting = false;
    }
  }

  // Initial load handled by cachedGet + $effect above; search triggers loadWorkouts directly
</script>

<div class="p-4 max-w-lg md:max-w-3xl mx-auto pb-20">
  <div class="flex items-center justify-between mb-6 pr-12 md:pr-0">
    <h1 class="text-2xl font-bold">History</h1>
    <div class="flex items-center gap-2">
      <button
        onclick={toggleEditMode}
        class="px-4 py-2 rounded-xl text-sm font-medium {editMode ? 'bg-neutral-700 text-white' : 'bg-neutral-800 text-neutral-300'}"
      >
        {editMode ? 'Done' : 'Edit'}
      </button>
      <a
        href="/history/new"
        class="px-4 py-2 rounded-xl text-sm font-medium"
        style="background-color: #22c55e; color: #0f0f0f;"
      >
        + Log Workout
      </a>
    </div>
  </div>

  <!-- Search -->
  <div class="relative mb-4">
    <input
      type="text"
      placeholder="Search by exercise name..."
      aria-label="Search by exercise name"
      value={searchQuery}
      oninput={(e) => onSearchInput(e.currentTarget.value)}
      class="w-full px-4 py-2.5 pr-20 rounded-xl text-sm bg-neutral-800 text-neutral-200 border border-neutral-700 outline-none focus:border-green-500/50 placeholder-neutral-500"
    />
    {#if searchQuery}
      <button
        onclick={clearSearch}
        aria-label="Clear search"
        class="absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center text-neutral-500 hover:text-neutral-300"
      >
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
        </svg>
      </button>
    {/if}
    {#if searching}
      <div class="absolute right-11 top-1/2 -translate-y-1/2">
        <div class="w-4 h-4 border-2 border-green-500 border-t-transparent rounded-full animate-spin"></div>
      </div>
    {/if}
  </div>

  <!-- Calendar Heatmap -->
  <section class="mb-4 rounded-xl p-3" style="background-color: #1a1a1a;">
    <CalendarHeatmap
      year={calYear}
      month={calMonth}
      days={calendarDays}
      onNavigate={onCalendarNavigate}
      onDayClick={onDayTap}
    />
  </section>

  {#if loading}
    <div class="flex justify-center py-12">
      <div class="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin"></div>
    </div>
  {:else if listError}
    <div class="rounded-xl p-6 text-center" style="background-color: #1a1a1a;">
      <p role="alert" class="text-neutral-400">Couldn't load your workouts.</p>
      <button
        onclick={retry}
        disabled={searching || retrying}
        class="mt-3 inline-flex min-h-[44px] items-center px-4 rounded-lg text-sm font-medium bg-neutral-800 text-neutral-200 hover:bg-neutral-700 transition-colors disabled:opacity-50"
      >
        {searching || retrying ? 'Trying again…' : 'Try again'}
      </button>
    </div>
  {:else if workouts.length === 0}
    <div class="rounded-xl p-6 text-center" style="background-color: #1a1a1a;">
      {#if search}
        <p class="text-neutral-500 break-words">No workouts match "{search.term}".</p>
      {:else}
        <p class="text-neutral-500">No workout history yet.</p>
      {/if}
    </div>
  {:else}
    <div class="space-y-2">
      {#each workouts as workout (workout.id)}
        <div id="workout-{workout.id}" class="rounded-xl overflow-hidden" style="background-color: #1a1a1a;">
          <button
            onclick={() => editMode ? toggleSelect(workout.id) : toggleExpand(workout.id)}
            class="w-full text-left p-4"
          >
            <div class="flex justify-between items-center">
              <div class="flex items-center gap-3">
                {#if editMode}
                  <div class="w-5 h-5 rounded border-2 flex items-center justify-center shrink-0 {selectedIds.has(workout.id) ? 'bg-green-500 border-green-500' : 'border-neutral-600'}">
                    {#if selectedIds.has(workout.id)}
                      <svg class="w-3 h-3 text-black" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"></path>
                      </svg>
                    {/if}
                  </div>
                {/if}
                <div>
                  <span class="font-medium">{formatDate(workout.date)}</span>
                  {#if workout.notes}
                    <span class="ml-2 text-sm text-neutral-500">{workout.notes}</span>
                  {/if}
                  {#if workout.source === 'apple_health'}
                    <span class="ml-2"><SourceBadge /></span>
                  {/if}
                </div>
              </div>
              <div class="flex items-center gap-3 text-sm text-neutral-500">
                <span>{workout.exerciseCount} exercises</span>
                <span>{#if workout.completedSetCount != null && workout.completedSetCount < workout.setCount}{workout.completedSetCount}/{/if}{workout.setCount} sets</span>
                {#if !editMode}
                  <svg class="w-4 h-4 transition-transform {expandedId === workout.id ? 'rotate-180' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>
                  </svg>
                {/if}
              </div>
            </div>
          </button>

          {#if !editMode && expandedId === workout.id}
            {@const detail = details[workout.id]}
            <div class="px-4 pb-4">
              {#if workout.startedAt}
                <div class="pt-2">
                  <HrSummary workoutId={workout.id} />
                </div>
              {/if}
              <!-- View toggle: detailed list vs. styled card -->
              {#if detail}
                <div class="flex justify-end pt-2 pb-3 border-t border-neutral-800">
                  <div class="inline-flex rounded-lg overflow-hidden border border-neutral-700 text-xs">
                    <button
                      onclick={() => (cardView = false)}
                      class="px-3 py-1.5 font-medium {!cardView ? 'bg-neutral-700 text-white' : 'text-neutral-400'}"
                    >
                      List
                    </button>
                    <button
                      onclick={() => (cardView = true)}
                      class="px-3 py-1.5 font-medium {cardView ? 'bg-neutral-700 text-white' : 'text-neutral-400'}"
                    >
                      Card
                    </button>
                  </div>
                </div>
              {/if}

              {#if detailStatus[workout.id] === 'error'}
                <div role="alert" class="py-3 flex items-center justify-between gap-3 border-t border-neutral-800">
                  <p class="text-sm text-neutral-400">{detail ? "Couldn't refresh this workout." : "Couldn't load this workout."}</p>
                  <button
                    onclick={() => loadDetail(workout.id, true)}
                    class="min-h-[44px] px-4 rounded-lg text-sm font-medium bg-neutral-800 text-neutral-200 hover:bg-neutral-700 transition-colors"
                  >
                    Try again
                  </button>
                </div>
              {/if}
              {#if !detail}
                {#if detailStatus[workout.id] !== 'error'}
                  <div role="status" aria-label="Loading workout" class="flex justify-center py-4 border-t border-neutral-800">
                    <div class="w-4 h-4 border-2 border-green-500 border-t-transparent rounded-full animate-spin"></div>
                  </div>
                {/if}
              {:else if cardView}
                <div class="pb-3">
                  <WorkoutCard workout={detail} />
                </div>
              {:else}
                <div class="pb-3 space-y-3">
                  {#each detail.exercises as we}
                    <div>
                      <div class="text-sm font-medium text-neutral-300 mb-1">
                        {#if searchTerm && we.exercise?.name?.toLowerCase().includes(searchTerm.toLowerCase())}
                          {@const name = we.exercise.name}
                          {@const idx = name.toLowerCase().indexOf(searchTerm.toLowerCase())}
                          {name.slice(0, idx)}<span class="text-green-400 font-semibold">{name.slice(idx, idx + searchTerm.length)}</span>{name.slice(idx + searchTerm.length)}
                        {:else}
                          {we.exercise?.name ?? 'Unknown exercise'}
                        {/if}
                      </div>
                      {#if we.sets && we.sets.length > 0}
                        {@const cardio = isCardio(we.exercise?.name ?? '')}
                        <div class="space-y-0.5 pl-2">
                          {#each we.sets as set, idx}
                            <div class="text-xs {set.isWarmup ? 'text-neutral-600' : 'text-neutral-400'} font-mono">
                              {#if set.isWarmup}<span class="text-neutral-600 mr-1">W</span>{:else}<span class="text-neutral-600 mr-1">{idx + 1}</span>{/if}
                              {#if cardio}
                                {set.reps ?? 0} min{#if set.resistance}, resistance {set.resistance}{/if}{#if set.distanceMeters && set.distanceMeters > 0}, {(set.distanceMeters / 1609.344).toFixed(2)} mi{/if}{#if set.energyKcal}, {Math.round(set.energyKcal)} kcal{/if}
                              {:else}
                                {set.reps ?? 0} reps
                                {#if set.weightKg}
                                  @ {kgToLbs(set.weightKg)} lbs
                                {/if}
                              {/if}
                              {#if set.source === 'apple_health'}
                                <span class="ml-1"><SourceBadge compact /></span>
                              {/if}
                              {#if !set.completed}
                                <span class="ml-1 text-amber-500/80">not done</span>
                              {/if}
                            </div>
                            {#if set.splits && set.splits.length > 0}
                              <div class="pl-2 py-1">
                                <SplitsTable splits={set.splits} />
                              </div>
                            {/if}
                          {/each}
                        </div>
                      {/if}
                    </div>
                  {/each}
                </div>
              {/if}

              <div class="flex gap-2 pt-2 border-t border-neutral-800">
                <a
                  href="/history/{workout.id}/edit"
                  class="flex-1 min-h-[44px] flex items-center justify-center py-2 rounded-lg text-sm font-medium text-center bg-neutral-800 text-neutral-200 hover:bg-neutral-700 transition-colors"
                >
                  Edit
                </a>
                <button
                  onclick={() => deleteConfirmId = workout.id}
                  class="flex-1 min-h-[44px] flex items-center justify-center py-2 rounded-lg text-sm font-medium bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors"
                >
                  Delete
                </button>
              </div>
            </div>
          {/if}
        </div>
      {/each}
    </div>
    {#if moreError}
      <div role="alert" class="py-3 flex items-center justify-between gap-3">
        <p class="text-sm text-neutral-400">Couldn't load older workouts.</p>
        <button
          onclick={retryMore}
          class="min-h-[44px] px-4 rounded-lg text-sm font-medium bg-neutral-800 text-neutral-200 hover:bg-neutral-700 transition-colors"
        >
          Try again
        </button>
      </div>
    {:else if hasMore}
      <!-- Empty marker: when it comes near the screen the next page loads by itself. -->
      <div bind:this={sentinel}>
        {#if loadingMore}
          <div role="status" aria-label="Loading older workouts" class="flex justify-center py-4">
            <div class="w-4 h-4 border-2 border-green-500 border-t-transparent rounded-full animate-spin"></div>
          </div>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<!-- Sticky bulk delete bar -->
{#if editMode && workouts.length > 0}
  <div class="fixed bottom-0 left-0 right-0 p-4 z-40" style="background: linear-gradient(transparent, #0f0f0f 30%);">
    <div class="max-w-lg md:max-w-3xl mx-auto">
      <button
        onclick={() => bulkDeleteConfirm = true}
        disabled={shownSelectedIds.length === 0}
        class="w-full py-3 rounded-xl text-sm font-medium transition-colors {shownSelectedIds.length > 0 ? 'bg-red-500 text-white' : 'bg-neutral-800 text-neutral-600 cursor-not-allowed'}"
      >
        Delete Selected{shownSelectedIds.length > 0 ? ` (${shownSelectedIds.length})` : ''}
      </button>
    </div>
  </div>
{/if}

<!-- Error toast -->
{#if errorMessage}
  <div class="fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl text-sm font-medium bg-red-500/90 text-white shadow-lg max-w-sm text-center">
    {errorMessage}
  </div>
{/if}

<!-- Single delete confirmation dialog -->
{#if deleteConfirmId !== null}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 flex items-center justify-center"
    style="background-color: rgba(0,0,0,0.6); backdrop-filter: blur(4px);"
    onclick={() => deleteConfirmId = null}
  >
    <div
      class="mx-4 w-full max-w-sm rounded-2xl p-6"
      style="background-color: #1a1a1a;"
      onclick={(e) => e.stopPropagation()}
    >
      <h3 class="text-lg font-semibold mb-2">Delete Workout</h3>
      <p class="text-sm text-neutral-400 mb-6">Delete this workout? This cannot be undone.</p>
      <div class="flex gap-3">
        <button
          onclick={() => deleteConfirmId = null}
          class="flex-1 py-2.5 rounded-xl text-sm font-medium bg-neutral-700 text-neutral-200"
        >
          Cancel
        </button>
        <button
          onclick={() => deleteConfirmId !== null && deleteWorkout(deleteConfirmId)}
          disabled={deleting}
          class="flex-1 py-2.5 rounded-xl text-sm font-medium bg-red-500 text-white disabled:opacity-50"
        >
          {deleting ? 'Deleting...' : 'Delete'}
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- Bulk delete confirmation dialog -->
{#if bulkDeleteConfirm}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 flex items-center justify-center"
    style="background-color: rgba(0,0,0,0.6); backdrop-filter: blur(4px);"
    onclick={() => bulkDeleteConfirm = false}
  >
    <div
      class="mx-4 w-full max-w-sm rounded-2xl p-6"
      style="background-color: #1a1a1a;"
      onclick={(e) => e.stopPropagation()}
    >
      <h3 class="text-lg font-semibold mb-2">Delete {shownSelectedIds.length} {shownSelectedIds.length === 1 ? 'Workout' : 'Workouts'}</h3>
      <p class="text-sm text-neutral-400 mb-6">Delete {shownSelectedIds.length} {shownSelectedIds.length === 1 ? 'workout' : 'workouts'}? This cannot be undone.</p>
      <div class="flex gap-3">
        <button
          onclick={() => bulkDeleteConfirm = false}
          class="flex-1 py-2.5 rounded-xl text-sm font-medium bg-neutral-700 text-neutral-200"
        >
          Cancel
        </button>
        <button
          onclick={bulkDelete}
          disabled={deleting || shownSelectedIds.length === 0}
          class="flex-1 py-2.5 rounded-xl text-sm font-medium bg-red-500 text-white disabled:opacity-50"
        >
          {deleting ? 'Deleting...' : `Delete ${shownSelectedIds.length}`}
        </button>
      </div>
    </div>
  </div>
{/if}
