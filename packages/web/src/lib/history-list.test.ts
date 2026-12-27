import { describe, expect, it } from 'vitest';
import { appendPage, mergeFirstPage } from './history-list';

const w = (id: number, date: string) => ({ id, date });
const ids = (rows: { id: number }[]) => rows.map(r => r.id);

describe('appendPage', () => {
  it('adds the rows of the page after the loaded ones', () => {
    expect(ids(appendPage([w(3, '2026-03-03'), w(2, '2026-03-02')], [w(1, '2026-03-01')]))).toEqual([3, 2, 1]);
  });

  it('skips a row that is already loaded (a page that overlaps by one)', () => {
    const loaded = [w(3, '2026-03-03'), w(2, '2026-03-02')];
    const page = [w(2, '2026-03-02'), w(1, '2026-03-01')];
    expect(ids(appendPage(loaded, page))).toEqual([3, 2, 1]);
  });

  it('keeps the loaded rows when the page is empty', () => {
    const loaded = [w(1, '2026-03-01')];
    expect(appendPage(loaded, [])).toEqual(loaded);
  });
});

describe('mergeFirstPage', () => {
  // Pages of 3; the loaded list is ids 9..1 on dates 09..01.
  const loaded = [9, 8, 7, 6, 5, 4, 3, 2, 1].map(id => w(id, `2026-03-0${id}`));

  it('with a deleted row: the fresh page pulls in the next older row and nothing repeats', () => {
    // Row 8 was deleted: the server's first page is now 9, 7, 6.
    const fresh = [w(9, '2026-03-09'), w(7, '2026-03-07'), w(6, '2026-03-06')];
    expect(ids(mergeFirstPage(fresh, loaded, 3))).toEqual([9, 7, 6, 5, 4, 3, 2, 1]);
  });

  it('with a new row on top: the old pages stay under it', () => {
    const fresh = [w(10, '2026-03-10'), w(9, '2026-03-09'), w(8, '2026-03-08')];
    expect(ids(mergeFirstPage(fresh, loaded, 3))).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  });

  it('with two rows on one date across the page edge: the one after the edge is kept once', () => {
    const sameDay = [w(12, '2026-03-05'), w(11, '2026-03-05'), w(10, '2026-03-05'), w(4, '2026-03-04')];
    const fresh = sameDay.slice(0, 2).concat(w(13, '2026-03-06')).sort((a, b) => b.id - a.id); // 13, 12, 11
    const merged = mergeFirstPage(fresh, sameDay, 3);
    expect(ids(merged)).toEqual([13, 12, 11, 10, 4]);
  });

  it('with a row whose date was edited: it shows once, at its new place', () => {
    // Row 2 moved from day 02 to day 10, so the fresh page has it; the loaded copy is old.
    const fresh = [w(2, '2026-03-10'), w(9, '2026-03-09'), w(8, '2026-03-08')];
    const merged = mergeFirstPage(fresh, loaded, 3);
    expect(ids(merged)).toEqual([2, 9, 8, 7, 6, 5, 4, 3, 1]);
    expect(merged.filter(r => r.id === 2)).toEqual([w(2, '2026-03-10')]);
  });

  it('with a short first page: that page is the whole list', () => {
    const fresh = [w(9, '2026-03-09'), w(8, '2026-03-08')];
    expect(ids(mergeFirstPage(fresh, loaded, 3))).toEqual([9, 8]);
  });

  it('with an empty first page: the list is empty', () => {
    expect(mergeFirstPage([], loaded, 3)).toEqual([]);
  });
});
