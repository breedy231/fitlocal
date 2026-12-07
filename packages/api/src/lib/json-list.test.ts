import { describe, it, expect } from 'vitest';
import { parseStringList } from './json-list';

describe('parseStringList', () => {
  it.each<[string, unknown, string[]]>([
    ['null', null, []],
    ['undefined', undefined, []],
    ['empty string', '', []],
    ['empty JSON array', '[]', []],
    ['JSON array of strings', '["chest","back"]', ['chest', 'back']],
    ['malformed JSON', '{bad', []],
    ['JSON string', '"chest"', []],
    ['JSON object', '{}', []],
    ['JSON number', '42', []],
    ['mixed JSON array drops non-strings', '[1,"barbell",null]', ['barbell']],
    ['an actual array drops non-strings', ['a', 2], ['a']],
    ['a number', 42, []],
    ['an object', { a: 1 }, []],
  ])('%s', (_label, raw, expected) => {
    expect(parseStringList(raw)).toEqual(expected);
  });
});
