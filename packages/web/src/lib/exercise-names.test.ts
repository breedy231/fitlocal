import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/api', async (orig) => ({ ...(await orig<typeof import('$lib/api')>()), api: apiMock }));
vi.mock('$app/env', () => ({ browser: true }));

import { ApiError } from '$lib/api';
import { loadExerciseNames, parseIdList } from './exercise-names';

beforeEach(() => { apiMock.mockReset(); });

describe('parseIdList', () => {
  it('reads an array of whole numbers', () => {
    expect(parseIdList('[11,22]')).toEqual([11, 22]);
  });
  it('treats nothing stored as empty', () => {
    expect(parseIdList(null)).toEqual([]);
    expect(parseIdList('')).toEqual([]);
    expect(parseIdList('[]')).toEqual([]);
  });
  it.each(['not json', '{"a":1}', '"11"', '11', 'null', '[1.5]', '["11"]', '[null]', '[0]', '[-3]', '[11,"x"]'])(
    'treats %s as empty',
    (raw) => expect(parseIdList(raw)).toEqual([]),
  );
  it('keeps a repeated id once', () => {
    expect(parseIdList('[11,22,11]')).toEqual([11, 22]);
  });
});

describe('loadExerciseNames', () => {
  it('returns one row per id, in order', async () => {
    apiMock.mockImplementation(async (p: string) => ({ id: Number(p.split('/')[2]), name: `Name ${p.split('/')[2]}` }));
    expect(await loadExerciseNames([22, 11])).toEqual([{ id: 22, name: 'Name 22' }, { id: 11, name: 'Name 11' }]);
  });
  it('names a failed lookup "Exercise #<id>"', async () => {
    apiMock.mockRejectedValue(new TypeError('Load failed'));
    expect(await loadExerciseNames([22])).toEqual([{ id: 22, name: 'Exercise #22' }]);
  });
  it('names a server error the same way', async () => {
    apiMock.mockRejectedValue(new ApiError('boom', 500));
    expect(await loadExerciseNames([22])).toEqual([{ id: 22, name: 'Exercise #22' }]);
  });
  it('leaves out a 404', async () => {
    apiMock.mockImplementation(async (p: string) => {
      if (p.endsWith('/22')) throw new ApiError('Not found', 404, { error: 'Not found' });
      return { id: 11, name: 'Bench' };
    });
    expect(await loadExerciseNames([11, 22])).toEqual([{ id: 11, name: 'Bench' }]);
  });
  it('keeps the id when a 404 does not come from the exercise route', async () => {
    apiMock.mockRejectedValue(new ApiError('Not found', 404));
    expect(await loadExerciseNames([22])).toEqual([{ id: 22, name: 'Exercise #22' }]);
    apiMock.mockRejectedValue(new ApiError('Not found', 404, '<html>nope</html>'));
    expect(await loadExerciseNames([22])).toEqual([{ id: 22, name: 'Exercise #22' }]);
  });
  it('gives nothing for no ids, with no requests', async () => {
    expect(await loadExerciseNames([])).toEqual([]);
    expect(apiMock).not.toHaveBeenCalled();
  });
});
