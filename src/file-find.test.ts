import { describe, expect, it } from 'vitest';
import { findTextRanges } from './file-find';

describe('findTextRanges', () => {
  it('finds case-insensitive non-overlapping matches by default', () => {
    expect(findTextRanges('Foo bar foo FOO', 'foo', false)).toEqual([
      { start: 0, end: 3 },
      { start: 8, end: 11 },
      { start: 12, end: 15 },
    ]);
  });

  it('respects case sensitivity when enabled', () => {
    expect(findTextRanges('Foo bar foo FOO', 'foo', true)).toEqual([
      { start: 8, end: 11 },
    ]);
  });

  it('returns empty array for empty query', () => {
    expect(findTextRanges('anything', '', false)).toEqual([]);
  });
});
