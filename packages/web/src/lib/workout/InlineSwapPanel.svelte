<script lang="ts">
  import type { GeneratedAlternative } from 'fitlocal-shared';
  import type { SwapCandidates } from './exercise-ops';
  import { hasWeight, kgToLbs } from './weight-units';
  import { formatDaysAgo } from '../days-ago';

  export type SwapReason = 'equipment' | 'variation';

  interface Props {
    // null = step 1 (reason picker); set = step 2 (alternatives).
    reason: SwapReason | null;
    candidates: SwapCandidates;
    onReason: (reason: SwapReason) => void;
    onPick: (alt: GeneratedAlternative, reason: SwapReason) => void;
    onCancel: () => void;
  }

  let { reason, candidates, onReason, onPick, onCancel }: Props = $props();
</script>

<div class="border-t border-neutral-700 bg-neutral-900/80">
  {#if reason === null}
    <!-- Step 1: reason picker -->
    <div class="px-4 py-3">
      <p class="text-xs text-neutral-400 mb-2 uppercase tracking-wider">Why are you swapping?</p>
      <div class="flex gap-2">
        <button
          onclick={() => onReason('equipment')}
          class="flex-1 min-h-[44px] rounded-lg text-sm font-medium text-white bg-neutral-700 active:bg-neutral-600 touch-manipulation"
        >
          Equipment taken
        </button>
        <button
          onclick={() => onReason('variation')}
          class="flex-1 min-h-[44px] rounded-lg text-sm font-medium text-white bg-neutral-700 active:bg-neutral-600 touch-manipulation"
        >
          Want a variation
        </button>
      </div>
      <button
        onclick={onCancel}
        class="mt-2 w-full min-h-[36px] text-xs text-neutral-500 touch-manipulation"
      >Cancel</button>
    </div>
  {:else}
    <!-- Step 2: alternative cards -->
    <div class="px-4 py-3">
      <p class="text-xs text-neutral-400 mb-2 uppercase tracking-wider">Choose alternative</p>
      {#if candidates === 'loading' || candidates === undefined}
        <div class="text-sm text-neutral-400 py-2 text-center">Loading…</div>
      {:else if candidates.length === 0}
        <div class="text-sm text-neutral-400 py-2 text-center">No alternatives found</div>
      {:else}
        <div class="space-y-2">
          {#each candidates as alt}
            <button
              onclick={() => onPick(alt, reason!)}
              class="w-full text-left px-3 py-3 min-h-[56px] rounded-lg bg-neutral-800 active:bg-neutral-700 touch-manipulation"
            >
              <div class="font-medium text-sm text-white leading-tight">{alt.name}</div>
              <div class="text-xs text-neutral-400 mt-0.5">
                {formatDaysAgo(alt.lastPerformedDaysAgo)}
                {#if hasWeight(alt.suggestedWeightKg)}
                  · {kgToLbs(alt.suggestedWeightKg)} lbs
                {/if}
              </div>
            </button>
          {/each}
        </div>
      {/if}
      <button
        onclick={onCancel}
        class="mt-2 w-full min-h-[36px] text-xs text-neutral-500 touch-manipulation"
      >Cancel</button>
    </div>
  {/if}
</div>
