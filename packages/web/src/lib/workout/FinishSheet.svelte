<script lang="ts">
  import { unfinishedSummary, type FinishPlan } from './unfinished-sets';

  // Bottom sheet shown when Finish Workout is tapped with strength sets still
  // unticked: remove them, mark everything done, or go back.
  interface Props {
    plan: FinishPlan;
    onRemove: () => void;
    onMarkAll: () => void;
    onClose: () => void;
  }

  let { plan, onRemove, onMarkAll, onClose }: Props = $props();
</script>

<div
  role="presentation"
  class="fixed inset-0 z-50 flex items-end justify-center"
  style="background-color: rgba(0,0,0,0.7); backdrop-filter: blur(4px);"
  onclick={(e) => { if (e.target === e.currentTarget) onClose(); }}
>
  <div class="w-full max-w-lg rounded-t-2xl px-5 pt-3 pb-8" style="background-color: #242424;" role="dialog" aria-modal="true" aria-labelledby="finish-sheet-title">
    <div class="flex justify-center pb-3">
      <div class="w-10 h-1 rounded-full bg-neutral-600"></div>
    </div>
    <h2 id="finish-sheet-title" class="text-lg font-bold text-white mb-1">Unfinished sets</h2>
    <p class="text-sm text-neutral-300">{unfinishedSummary(plan)}</p>
    <p class="text-xs text-neutral-500 mt-1 mb-5">
      {#if plan.completedSetCount === 0}
        Nothing is marked done, so removing them leaves an empty workout.
      {:else}
        Removed sets are deleted and won't count toward your history or next session's weights.
      {/if}
    </p>
    <div class="space-y-2">
      <button
        onclick={onRemove}
        class="w-full min-h-[48px] py-3 rounded-xl text-base font-semibold active:opacity-80 touch-manipulation"
        style="background-color: #22c55e; color: #0f0f0f;"
      >Remove unfinished sets</button>
      <button
        onclick={onMarkAll}
        class="w-full min-h-[48px] py-3 rounded-xl text-base font-medium text-neutral-200 bg-neutral-800 active:bg-neutral-700 touch-manipulation"
      >Mark all done</button>
      <button
        onclick={onClose}
        class="w-full min-h-[48px] py-3 rounded-xl text-base font-medium text-neutral-400 active:text-white touch-manipulation"
      >Go back</button>
    </div>
  </div>
</div>
