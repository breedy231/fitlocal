<script lang="ts" generics="E extends { id: number }">
  import type { Snippet } from 'svelte';

  // The log page's "Warm-up & stretches" section: logged stretch, mobility and
  // foam-roll moves, collapsed by default. Expanded, they are the same cards as
  // any exercise (tickable, editable); `item` renders one exercise's content.
  interface Props {
    exercises: E[];
    item: Snippet<[E]>;
    /** Expanded or not. Bindable so the page can open it after a stretch is added. */
    open?: boolean;
  }

  let { exercises, item, open = $bindable(false) }: Props = $props();
</script>

{#if exercises.length > 0}
  <div class="mb-4">
    <button
      onclick={() => (open = !open)}
      aria-expanded={open}
      class="w-full min-h-[44px] px-4 py-3 rounded-xl flex items-center justify-between text-left text-sm font-medium text-neutral-400 hover:text-neutral-200 touch-manipulation"
      style="background-color: #1a1a1a;"
    >
      <span>Warm-up &amp; stretches ({exercises.length})</span>
      <svg aria-hidden="true" class="w-5 h-5 text-neutral-500 transition-transform {open ? 'rotate-180' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>
      </svg>
    </button>
    {#if open}
      <div class="space-y-4 mt-4">
        {#each exercises as ex (ex.id)}
          <div id="exercise-{ex.id}" class="rounded-xl overflow-hidden" style="background-color: #1a1a1a;">
            {@render item(ex)}
          </div>
        {/each}
      </div>
    {/if}
  </div>
{/if}
