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
//
// These helpers are fed dates read from the database and from query strings,
// and not all of those are real days ("2025-01-32"). They never throw: addDays
// and mondayOf hand such a value back unchanged (it then matches no real day),
// and daysBetween returns NaN (every comparison with it is false).
export function addDays(date: string, days: number): string {
  if (!isCalendarDate(date)) return date;
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Monday (YYYY-MM-DD) of the Mon-Sun week that contains `date`.
export function mondayOf(date: string): string {
  if (!isCalendarDate(date)) return date;
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0=Sun
  return addDays(date, -((dow + 6) % 7));
}

// Whole days from `from` to `to` (both YYYY-MM-DD).
export function daysBetween(from: string, to: string): number {
  if (!isCalendarDate(from) || !isCalendarDate(to)) return NaN;
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

// True for a real calendar day written as YYYY-MM-DD ("2026-02-31" is not one).
export function isCalendarDate(date: unknown): date is string {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const ms = Date.parse(`${date}T12:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

// SQLite expression for the Monday (YYYY-MM-DD) of the Mon-Sun week that holds
// the date in `column`; the SQL twin of mondayOf(). Group weeks by this, never
// by strftime('%Y-W%W'): %W restarts at 00 on Jan 1, which splits the week that
// contains New Year into two buckets. `column` is trusted SQL, not user input.
export function mondayOfSql(column: string): string {
  return `CASE WHEN strftime('%w', ${column}) = '1' THEN ${column} ELSE date(${column}, 'weekday 1', '-7 days') END`;
}
