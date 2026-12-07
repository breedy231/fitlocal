// Pure calendar-date helpers (no DB import, safe for any module or test).
//
// FitLocal is single-user (Brendan, America/Chicago). Workout `date` is stored
// as the user's local calendar date, so "is this workout happening today?" must
// be answered in that timezone, not the server's UTC.
const USER_TZ = 'America/Chicago';

// Local calendar date ("YYYY-MM-DD") for `at` in the user's timezone.
export function localDate(at: Date = new Date(), tz: string = USER_TZ): string {
  // en-CA formats as YYYY-MM-DD, which is exactly what we store.
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(at);
}

// Calendar-date arithmetic on "YYYY-MM-DD" strings. Anchored at noon UTC so it
// never depends on the server's timezone or a DST shift.
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Monday (YYYY-MM-DD) of the Mon-Sun week that contains `date`.
export function mondayOf(date: string): string {
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0=Sun
  return addDays(date, -((dow + 6) % 7));
}

// Whole days from `from` to `to` (both YYYY-MM-DD).
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}
