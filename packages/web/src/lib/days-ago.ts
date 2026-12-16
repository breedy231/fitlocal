// "Last done" wording for the generate page and the swap panels. The API sends
// `lastPerformedDaysAgo` with one decimal (the generator sorts on the decimals),
// and both the generator and the swap route use 999 for "no history". Show
// whole days only.
export function formatDaysAgo(days: number): string {
  // Negative (clock skew) and NaN both read as today; never show a negative.
  if (!(days >= 1)) return 'today';
  if (days >= 999) return 'never';
  const whole = Math.round(days); // 998.6 rounds up to the 999 "no history" value
  return whole >= 999 ? 'never' : `${whole}d ago`;
}
