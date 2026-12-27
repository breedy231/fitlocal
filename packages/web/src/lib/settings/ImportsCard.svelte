<script lang="ts">
  import { api, OfflineError } from '$lib/api';
  import { invalidateAfterMutation } from '$lib/api-cache.svelte';
  import { showToast } from '$lib/toast';
  import { healthUploadSizeError } from '$lib/health-upload';

  let importStatus = $state('');
  let importing = $state(false);

  let healthImporting = $state(false);
  let healthImportResult = $state('');
  let healthImportLatest = $state<{ label: string; date: string | null; stale: boolean }[]>([]);
  // Expected metrics with no data in the last 14 days of the export (#90)
  let healthImportMissing = $state('');

  const STALE_DAYS = 7;

  const METRIC_DISPLAY_ORDER: Array<{ key: string; label: string }> = [
    { key: 'bodyWeight', label: 'Body weight' },
    { key: 'steps', label: 'Steps' },
    { key: 'calories', label: 'Calories' },
    { key: 'protein', label: 'Protein' },
    { key: 'hrv', label: 'HRV' },
    { key: 'restingHr', label: 'Resting HR' },
    { key: 'sleep', label: 'Sleep' },
  ];

  async function handleHealthExport(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    healthImportResult = '';
    healthImportLatest = [];
    healthImportMissing = '';
    const sizeError = healthUploadSizeError(file.size);
    if (sizeError) {
      healthImportResult = sizeError;
      showToast(sizeError, 'error');
      input.value = '';
      return;
    }

    healthImporting = true;
    try {
      const buffer = await file.arrayBuffer();
      const result = await api<{
        daysProcessed: number;
        dateRange: string;
        inserted: number;
        updated: number;
        latestByMetric?: Record<string, string>;
        missingMetrics?: Array<{ metric: string; latestDate: string | null; windowStart: string; windowEnd: string }>;
      }>('/health/import-apple', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: buffer,
      });
      healthImportResult = `Imported ${result.daysProcessed} days (${result.dateRange}). ${result.inserted} new, ${result.updated} updated.`;

      const latestByMetric = result.latestByMetric || {};
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      healthImportLatest = METRIC_DISPLAY_ORDER.map(({ key, label }) => {
        const dateStr = latestByMetric[key] ?? null;
        let stale = true;
        if (dateStr) {
          const d = new Date(dateStr + 'T00:00:00');
          const diffDays = Math.floor((today.getTime() - d.getTime()) / (1000 * 60 * 60 * 24));
          stale = diffDays > STALE_DAYS;
        }
        return { label, date: dateStr, stale };
      });

      const missing = result.missingMetrics || [];
      if (missing.length > 0) {
        const labelOf = (key: string) => METRIC_DISPLAY_ORDER.find(m => m.key === key)?.label ?? key;
        const parts = missing.map(m => `${labelOf(m.metric)} (last ${m.latestDate ?? 'never'})`);
        healthImportMissing = `No ${parts.join(', ')} in the export's last 14 days (${missing[0].windowStart} to ${missing[0].windowEnd}). Nothing is writing these to Apple Health: check the source app's Health permissions.`;
        showToast(`Imported, but missing: ${missing.map(m => labelOf(m.metric)).join(', ')}`, 'info', 6000);
      } else {
        showToast('Health data imported!', 'success');
      }
    } catch (err: any) {
      healthImportResult = err.message || 'Import failed';
      healthImportLatest = [];
      // api() already toasted an offline POST; don't say it twice.
      if (!(err instanceof OfflineError)) showToast(healthImportResult, 'error');
    } finally {
      healthImporting = false;
      input.value = '';
    }
  }

  async function handleFileImport(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    importing = true;
    importStatus = '';
    try {
      const csvText = await file.text();
      const result = await api<{
        message: string;
        workoutsCreated: number;
        setsCreated: number;
        workoutsSkipped?: number;
        rowsSkippedInvalidDate?: number;
      }>(
        '/import/fitbod',
        {
          method: 'POST',
          headers: { 'Content-Type': 'text/csv' },
          body: csvText,
        }
      );
      importStatus = `Imported ${result.workoutsCreated} workouts, ${result.setsCreated} sets`;
      // The first counts dates, the second counts CSV rows.
      if (result.workoutsSkipped) importStatus += `, skipped ${result.workoutsSkipped} days that already had a workout`;
      if (result.rowsSkippedInvalidDate) importStatus += `, ${result.rowsSkippedInvalidDate} rows had no valid date`;
      invalidateAfterMutation('/workouts');
    } catch (err: any) {
      importStatus = `Error: ${err.message}`;
    } finally {
      importing = false;
      input.value = '';
    }
  }
</script>

<!-- Fitbod Import -->
<div class="rounded-xl p-4" style="background-color: #1a1a1a;">
  <h2 class="font-medium mb-3">Fitbod Import</h2>
  <p class="text-sm text-neutral-400 mb-3">Upload a Fitbod CSV export to import workout history. Re-importing is safe: days that already have a workout are skipped.</p>
  <label class="block w-full cursor-pointer relative focus-within:ring-2 focus-within:ring-green-500 rounded-lg">
    <div class="py-3 px-4 rounded-lg bg-neutral-800 text-center text-neutral-300 min-h-[48px] flex items-center justify-center">
      {#if importing}
        <div class="w-5 h-5 border-2 border-green-500 border-t-transparent rounded-full animate-spin mr-2"></div>
        Importing...
      {:else}
        Select Fitbod CSV File
      {/if}
    </div>
    <input type="file" accept=".csv" onchange={handleFileImport} class="sr-only" disabled={importing} />
  </label>
  {#if importStatus}
    <p class="text-sm mt-2 {importStatus.startsWith('Error') ? 'text-red-400' : 'text-green-400'}">
      {importStatus}
    </p>
  {/if}
</div>

<!-- Apple Health Import -->
<div class="rounded-xl p-4" style="background-color: #1a1a1a;">
  <h2 class="font-medium mb-3">Apple Health Import</h2>
  <p class="text-sm text-neutral-400 mb-3">
    Import your full health history from the Apple Health app. Go to <strong>Health &gt; Profile (top right) &gt; Export All Health Data</strong>, then AirDrop the zip to your Mac and upload it here.
  </p>

  <label class="block w-full cursor-pointer mb-3 relative focus-within:ring-2 focus-within:ring-green-500 rounded-lg">
    <div class="py-3 px-4 rounded-lg bg-neutral-800 text-center text-neutral-300 min-h-[48px] flex items-center justify-center">
      {#if healthImporting}
        <div class="w-5 h-5 border-2 border-green-500 border-t-transparent rounded-full animate-spin mr-2"></div>
        Importing (this may take a minute)...
      {:else}
        Select Apple Health Export (.zip)
      {/if}
    </div>
    <input type="file" accept=".zip" onchange={handleHealthExport} class="sr-only" disabled={healthImporting} />
  </label>
  {#if healthImportResult}
    <p class="text-xs mt-2 {healthImportResult.startsWith('Imported') ? 'text-green-400' : 'text-red-400'} leading-relaxed">
      {healthImportResult}
    </p>
    {#if healthImportMissing}
      <p class="text-xs mt-2 text-amber-400 leading-relaxed">⚠️ {healthImportMissing}</p>
    {/if}
    {#if healthImportLatest.length}
      <div class="mt-2 rounded-lg bg-neutral-800 px-3 py-2">
        {#each healthImportLatest as item}
          <div class="flex justify-between text-xs py-0.5">
            <span class="text-neutral-400">{item.label}</span>
            <span class={item.stale ? 'text-amber-400' : 'text-neutral-300'}>{item.date ?? 'no data'} {item.stale ? '⚠️' : ''}</span>
          </div>
        {/each}
      </div>
    {/if}
  {/if}

  <p class="text-xs text-neutral-600 mt-2">Imports HRV, resting heart rate, sleep, steps, body weight, calories, and protein. Safe to re-import — data is merged by date.</p>
</div>
