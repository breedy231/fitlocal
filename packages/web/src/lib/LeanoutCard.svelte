<script lang="ts">
  import { cachedGet, invalidateAfterMutation } from '$lib/api-cache.svelte';
  import { api } from '$lib/api';
  import { showToast } from '$lib/toast';
  import Expandable from '$lib/Expandable.svelte';
  import { KG_TO_LBS, cmToInches, type LeanoutStatus, type UserGoals } from 'fitlocal-shared';
  import { cardTitle, paceLabelFor, paceGoalHint, runsLine, intakeBlock, weeklyRateLb } from '$lib/cut-card';

  // Lean-out / cut progress (#132, spec 29). Shown only once a goal mode is set in Settings.
  const statusCache = cachedGet<LeanoutStatus>('/leanout-status');
  const goalsCache = cachedGet<UserGoals>('/goals');
  const status = $derived(statusCache.data);
  const visible = $derived(!!status && (status.mode.mode === 'leanout' || status.mode.pending != null));

  let expanded = $state(false);
  let waistIn = $state('');
  let saving = $state(false);

  const isCut = $derived(status?.goal === 'cut');
  const rateLb = $derived(status && isCut ? weeklyRateLb(status.weight) : null);
  const pace = $derived(status ? paceLabelFor(status.goal, status.weight.pace) : null);
  const runs = $derived(status ? runsLine(status) : null);
  // No intake block while a cut is only pending.
  const intake = $derived(status && isCut && status.mode.mode === 'leanout' ? intakeBlock(status.intake, goalsCache.data?.targetCalories ?? null) : null);

  const header = $derived.by(() => {
    if (!status) return null;
    const p = status.mode.pending;
    if (p?.reason === 'starts_later') {
      return { label: `Starts ${new Date(p.startDate + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`, color: '#737373' };
    }
    if (p?.reason === 'reentry') return { label: 'After re-entry', color: '#737373' };
    if (status.onTrack === true) return { label: 'On track', color: '#22c55e' };
    if (status.onTrack === false) return { label: 'Off track', color: '#f59e0b' };
    return { label: 'Not enough data', color: '#737373' };
  });

  const fmtDate = (d: string | null) =>
    d ? new Date(d + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
  const signed = (n: number, digits = 1) => `${n > 0 ? '+' : ''}${n.toFixed(digits)}`;

  async function saveWaist() {
    const v = parseFloat(waistIn);
    if (!(v > 15 && v < 80)) {
      showToast('Enter your waist in inches', 'error');
      return;
    }
    saving = true;
    try {
      await api('/health/sync', { method: 'POST', body: JSON.stringify({ waistIn: v }) });
      waistIn = '';
      invalidateAfterMutation(['/health/sync', '/leanout-status']);
      showToast('Waist saved', 'success');
    } catch (err: any) {
      showToast(err.message || 'Failed to save', 'error');
    } finally {
      saving = false;
    }
  }
</script>

{#if visible && status && header}
  <section class="mb-6">
  <div class="rounded-xl p-4" style="background-color: #1a1a1a;">
    <button class="w-full min-h-[44px]" onclick={() => (expanded = !expanded)}>
      <div class="flex items-center justify-between">
        <h3 class="text-sm font-medium text-neutral-400 uppercase tracking-wide">{cardTitle(status.goal)}</h3>
        <div class="flex items-center gap-2">
          <span class="text-xs" style="color: {header.color};">{header.label}</span>
          <span class="text-neutral-500 text-xs">{expanded ? '▲' : '▼'}</span>
        </div>
      </div>
    </button>

    <Expandable {expanded}>
      <div class="mt-3 pt-3 border-t border-neutral-800 space-y-3 text-sm">
        <div class="flex justify-between">
          <span class="text-neutral-400">Weight</span>
          <span class="text-right">
            {#if status.weight.latestKg != null}
              {(status.weight.latestKg * KG_TO_LBS).toFixed(1)} lb
            {/if}
            {#if status.weight.weeklyRatePct != null}
              <span class="text-neutral-400">· {rateLb != null ? `${signed(rateLb)} lb/wk (${signed(status.weight.weeklyRatePct, 2)}%)` : `${signed(status.weight.weeklyRatePct, 2)}%/wk`}</span>
            {/if}
            {#if pace}
              <span class="block text-xs" style="color: {pace.color};">{pace.label} ({paceGoalHint(status.goal)})</span>
            {/if}
          </span>
        </div>

        {#if runs}
          <p class="text-neutral-300">{runs}</p>
        {/if}

        {#if intake}
          <div>
            <span class="text-neutral-400">Intake</span>
            <p class="text-xs text-neutral-300 mt-1">{intake.headline}</p>
            {#if intake.detail}
              <p class="text-xs text-neutral-500 mt-0.5">{intake.detail}</p>
            {/if}
          </div>
        {/if}

        <div class="flex justify-between">
          <span class="text-neutral-400">Waist</span>
          <span class="text-right">
            {#if status.waistCm.latest != null}
              {cmToInches(status.waistCm.latest).toFixed(1)} in
              <span class="text-neutral-500 text-xs">{fmtDate(status.waistCm.latestDate)}</span>
              {#if status.waistCm.change != null}
                <span class="block text-xs text-neutral-400">{signed(cmToInches(status.waistCm.change))} in since {fmtDate(status.waistCm.sinceDate)}</span>
              {/if}
            {:else}
              <span class="text-neutral-500">No readings yet</span>
            {/if}
          </span>
        </div>

        <div class="flex justify-between">
          <span class="text-neutral-400">Body fat</span>
          <span class="text-right">
            {#if status.bodyFatPct.latest != null}
              {status.bodyFatPct.latest.toFixed(1)}%
              <span class="text-neutral-500 text-xs">{fmtDate(status.bodyFatPct.latestDate)}</span>
              {#if status.bodyFatPct.change != null}
                <span class="block text-xs text-neutral-400">{signed(status.bodyFatPct.change)} pts since {fmtDate(status.bodyFatPct.sinceDate)}</span>
              {/if}
            {:else}
              <span class="text-neutral-500">None from Apple Health</span>
            {/if}
          </span>
        </div>

        <div>
          <span class="text-neutral-400">Main lifts (best e1RM, last 2 wks vs 4 wks before)</span>
          {#if status.lifts.length === 0}
            <p class="text-neutral-500 text-xs mt-1">Not enough sessions yet.</p>
          {:else}
            <ul class="mt-1 space-y-1">
              {#each status.lifts as lift (lift.exerciseId)}
                <li class="flex justify-between text-xs">
                  <span class="text-neutral-300 truncate pr-2">{lift.name}</span>
                  <span style="color: {lift.status === 'holding' ? '#22c55e' : '#ef4444'};">
                    {(lift.recentE1rmKg * KG_TO_LBS).toFixed(0)} lb ({signed(lift.changePct)}%)
                  </span>
                </li>
              {/each}
            </ul>
          {/if}
        </div>

        <div class="flex gap-2">
          <input
            type="number"
            inputmode="decimal"
            step="0.1"
            bind:value={waistIn}
            placeholder="Waist (in)"
            aria-label="Waist in inches"
            class="flex-1 px-3 py-2 rounded-lg bg-neutral-800 text-neutral-200 text-sm border-none outline-none min-h-[44px]"
          />
          <button
            onclick={saveWaist}
            disabled={saving || !waistIn}
            class="px-4 rounded-lg bg-green-600 text-white font-medium text-sm min-h-[44px] disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Log waist'}
          </button>
        </div>
      </div>
    </Expandable>
  </div>
  </section>
{/if}
