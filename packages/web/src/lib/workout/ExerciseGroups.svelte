<script lang="ts" generics="E extends { id: number }">
  import type { Snippet } from 'svelte';
  import type { ExerciseGroup } from './workout-summary';

  // The log page's exercise list: single exercises as cards, superset partners
  // inside one bracketed frame. `item` renders one exercise's content.
  interface Props {
    groups: ExerciseGroup<E>[];
    item: Snippet<[E]>;
  }

  let { groups, item }: Props = $props();
</script>

<div class="space-y-4 mb-6">
  {#each groups as group}
    {#if group.supersetGroup !== null && group.exercises.length > 1}
      <!-- Superset group with visual bracket -->
      <div class="flex gap-0">
        <div class="w-1.5 shrink-0 rounded-full my-2" style="background-color: #3b82f6;"></div>
        <div class="flex-1 rounded-xl overflow-hidden border border-blue-500/30" style="background-color: #1a1a1a;">
          <div class="px-4 py-1.5 text-xs font-bold text-blue-400 uppercase tracking-wider border-b border-blue-500/20" style="background-color: #1e3a5f20;">
            Superset · 30s rest between
          </div>
          {#each group.exercises as ex, gIdx}
            <div id="exercise-{ex.id}" class="{gIdx > 0 ? 'border-t border-neutral-800' : ''}">
              {@render item(ex)}
            </div>
          {/each}
        </div>
      </div>
    {:else}
      {#each group.exercises as ex}
        <div id="exercise-{ex.id}" class="rounded-xl overflow-hidden" style="background-color: #1a1a1a;">
          {@render item(ex)}
        </div>
      {/each}
    {/if}
  {/each}
</div>
