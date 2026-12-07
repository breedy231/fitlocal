// The browser's calendar date as YYYY-MM-DD. `toISOString()` is UTC, which is
// already tomorrow on a Central evening.
export function toLocalDateStr(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
