// The browser's calendar date as YYYY-MM-DD. `toISOString()` is UTC, which is
// already tomorrow on a Central evening.
export function toLocalDateStr(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const DATE_STR = /^\d{4}-\d{2}-\d{2}$/;

// Add calendar days to a YYYY-MM-DD string. Anchored at local noon and read back
// with local getters, so a DST change or the device's zone can't move the answer
// by a day. Returns the input unchanged if it is not YYYY-MM-DD.
export function addDaysStr(date: string, days: number): string {
  if (!DATE_STR.test(date)) return date;
  const d = new Date(date + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return date;
  d.setDate(d.getDate() + days);
  return toLocalDateStr(d);
}

// The Monday of the Mon-Sun week that holds `date` (Sunday belongs to the week
// before). Returns the input unchanged if it is not YYYY-MM-DD.
export function mondayOfStr(date: string): string {
  if (!DATE_STR.test(date)) return date;
  const d = new Date(date + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return date;
  return addDaysStr(date, -((d.getDay() + 6) % 7));
}
