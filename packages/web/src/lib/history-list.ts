// Pure list logic for the History page's paging. Rows are sorted the way the
// server sorts them: date descending, then id descending.

interface Row {
  id: number;
  date: string;
}

/** Add the rows of `page` whose id is not in `loaded` yet. */
export function appendPage<T extends Row>(loaded: T[], page: T[]): T[] {
  const known = new Set(loaded.map(w => w.id));
  const added = page.filter(w => !known.has(w.id));
  return added.length === 0 ? loaded : [...loaded, ...added];
}

/** True when `row` sorts after `last` in the list (an older date, or the same date and a smaller id). */
function sortsAfter(row: Row, last: Row): boolean {
  return row.date < last.date || (row.date === last.date && row.id < last.id);
}

/**
 * A fresh first page arrived while older pages are loaded: the fresh rows, then the
 * loaded rows that sort after the last fresh row. A first page shorter than `pageSize`
 * is the whole list, so nothing else is kept. Only for the unfiltered list.
 */
export function mergeFirstPage<T extends Row>(fresh: T[], loaded: T[], pageSize: number): T[] {
  if (fresh.length < pageSize) return fresh;
  const last = fresh[fresh.length - 1];
  // A row whose date was edited can be in both: the fresh copy wins.
  const freshIds = new Set(fresh.map(w => w.id));
  return [...fresh, ...loaded.filter(w => sortsAfter(w, last) && !freshIds.has(w.id))];
}
