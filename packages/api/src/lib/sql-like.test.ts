import { describe, it, expect } from 'vitest';
import { likeContains } from './sql-like.js';

describe('likeContains', () => {
  it('wraps plain text in %...%', () => {
    expect(likeContains('bench')).toBe('%bench%');
  });
  it('escapes % and _ so they match themselves', () => {
    expect(likeContains('50%')).toBe('%50\\%%');
    expect(likeContains('a_b')).toBe('%a\\_b%');
  });
  it('escapes the escape character first', () => {
    expect(likeContains('a\\b')).toBe('%a\\\\b%');
    expect(likeContains('\\%')).toBe('%\\\\\\%%');
  });
  it('gives a bare %% for an empty string', () => {
    expect(likeContains('')).toBe('%%');
  });
});
