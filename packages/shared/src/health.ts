/**
 * Health / HealthKit sync response shapes.
 */

export interface HealthSnapshot {
  id: number;
  date: string;
  restingHr: number | null;
  hrv: number | null;
  sleepHours: number | null;
  calories: number | null;
  proteinG: number | null;
  steps: number | null;
  bodyWeightKg: number | null;
  /** Body-fat percentage, 0-100. */
  bodyFatPct: number | null;
  leanMassKg: number | null;
  waistCm: number | null;
}

export interface HealthSyncRequest {
  hrv?: number;
  restingHr?: number;
  sleepHours?: number;
  steps?: number;
  bodyWeightKg?: number;
  bodyWeightLbs?: number;
  calories?: number;
  proteinG?: number;
  /** Percent (18.5) or HealthKit fraction (0.185). */
  bodyFatPct?: number;
  leanMassKg?: number;
  leanMassLbs?: number;
  waistCm?: number;
  waistIn?: number;
}

/** POST /health/sync-batch */
export interface HealthSyncBatchRequest {
  snapshots: Array<{
    date: string;
    hrv?: number;
    restingHr?: number;
    sleepHours?: number;
    steps?: number;
    bodyWeightKg?: number;
    calories?: number;
    proteinG?: number;
    bodyFatPct?: number;
    leanMassKg?: number;
    waistCm?: number;
  }>;
}
export interface HealthSyncBatchResponse {
  synced: { date: string; action: 'inserted' | 'updated' }[];
}

/** POST /health/import-samples */
export interface HealthImportSamplesRequest {
  /** bodyFat: percent or fraction; leanMass: kg; waist: cm. */
  type: 'hrv' | 'restingHr' | 'sleep' | 'steps' | 'bodyWeight' | 'calories' | 'bodyFat' | 'leanMass' | 'waist';
  samples: { date: string; value: number }[];
}
export interface HealthImportSamplesResponse {
  type: string;
  samplesReceived: number;
  daysAggregated: number;
  inserted: number;
  updated: number;
}

/** POST /health/import-apple */
export interface HealthImportAppleResponse {
  daysProcessed: number;
  dateRange: string;
  inserted: number;
  updated: number;
  sampleCounts: Record<string, number>;
  latestByMetric: Record<string, string>;
}

/**
 * HealthKit reports body fat as a fraction (0.185); people type a percent (18.5).
 * Values at or below 1 are read as a fraction. Out-of-range values give null.
 */
export function normalizeBodyFatPct(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  const pct = value <= 1 ? value * 100 : value;
  return pct > 0 && pct < 70 ? Math.round(pct * 10) / 10 : null;
}
