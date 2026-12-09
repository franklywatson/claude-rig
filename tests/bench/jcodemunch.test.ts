import { describe, it, expect } from 'vitest';
import {
  readToolChars, parseCsvLine, parseMunch, outlineSpans, medianSymbolChars, isIdentifierPattern, findRepo,
  resultCount, readsBeforeEdit,
} from '../../bench/tool-layer/jcodemunch.js';

describe('readToolChars', () => {
  it('counts cat -n style prefixes per line', () => {
    // "     1\tab\n" = 6 + 1 + 2 + 1
    expect(readToolChars('ab\n')).toBe(10);
    expect(readToolChars('ab\ncd')).toBe(20);
  });
  it('caps lines and line length like the Read tool', () => {
    expect(readToolChars('x\n'.repeat(3000))).toBe(2000 * 9);
    expect(readToolChars('y'.repeat(5000))).toBe(6 + 1 + 2000 + 1);
  });
});

describe('parseCsvLine', () => {
  it('handles quoted fields and doubled quotes', () => {
    expect(parseCsvLine('a,"b,c","d ""e"""')).toEqual(['a', 'b,c', 'd "e"']);
  });
});

const OUTLINE = [
  '#MUNCH/1 tool=get_file_outline enc=fo1',
  '',
  '@1=src/',
  'repo=r file=src/a.ts __tables=s:symbols:id|name|kind|signature|line|end_line|parent|summary',
  '',
  's,@1a.ts::f#function,f,function,"function f(a, b)",1,3,,F',
  's,@1a.ts::K#constant,K,constant,const K = 1,5,5,,K',
  's,@1a.ts::C#class,C,class,class C,6,10,,C',
].join('\n');

describe('parseMunch / outlineSpans', () => {
  it('decodes tables and expands dictionary references', () => {
    const [t] = parseMunch(OUTLINE);
    expect(t.name).toBe('symbols');
    expect(t.rows[0]).toMatchObject({ id: 'src/a.ts::f#function', signature: 'function f(a, b)', line: '1', end_line: '3' });
  });
  it('keeps only bodied symbols', () => {
    expect(outlineSpans(OUTLINE)).toEqual([
      { kind: 'function', line: 1, endLine: 3 },
      { kind: 'class', line: 6, endLine: 10 },
    ]);
  });
  it('falls back to a JSON payload', () => {
    expect(outlineSpans(JSON.stringify({ symbols: [{ kind: 'method', line: 2, end_line: 4 }] }))).toHaveLength(1);
    expect(outlineSpans('not json')).toEqual([]);
  });
});

describe('medianSymbolChars', () => {
  it('sizes the median symbol body', () => {
    const content = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8'].join('\n');
    const spans = [{ kind: 'function', line: 1, endLine: 1 }, { kind: 'function', line: 2, endLine: 4 }, { kind: 'class', line: 5, endLine: 8 }];
    expect(medianSymbolChars(content, spans)).toBe('l2\nl3\nl4'.length);
    expect(medianSymbolChars(content, [])).toBe(0);
  });
});

describe('isIdentifierPattern / findRepo', () => {
  it('accepts symbol-shaped names only', () => {
    expect(isIdentifierPattern('handlePreToolUse')).toBe(true);
    expect(isIdentifierPattern('snake_case')).toBe(true);
    expect(isIdentifierPattern('TODO')).toBe(false);
    expect(isIdentifierPattern('foo.*bar')).toBe(false);
    expect(isIdentifierPattern('ab')).toBe(false);
  });
  it('picks the longest containing root', () => {
    const repos = [{ root: '/r', id: 'a' }, { root: '/r/.worktrees/x', id: 'b' }, { root: '', id: 'c' }];
    expect(findRepo('/r/.worktrees/x/src/a.ts', repos)?.id).toBe('b');
    expect(findRepo('/r/src/a.ts', repos)?.id).toBe('a');
    expect(findRepo('/rx/a.ts', repos)).toBeNull();
  });
});

describe('resultCount', () => {
  it('counts MUNCH rows and JSON arrays; empty results are zero', () => {
    expect(resultCount(OUTLINE)).toBe(3);
    expect(resultCount(JSON.stringify({ repo: 'r', file: 'x', symbols: [] }))).toBe(0);
    expect(resultCount(JSON.stringify({ results: [{ a: 1 }, { a: 2 }] }))).toBe(2);
    expect(resultCount(JSON.stringify({ meta: { hits: [1] } }))).toBe(1);
    expect(resultCount('plain text')).toBe(0);
  });
});

describe('readsBeforeEdit', () => {
  it('flags only reads followed by an edit of the same file', () => {
    const calls = [
      { tool: 'Read', input: { file_path: '/a' } },
      { tool: 'Read', input: { file_path: '/b' } },
      { tool: 'Edit', input: { file_path: '/a' } },
      { tool: 'Read', input: { file_path: '/a' } },
      { tool: 'Write', input: { file_path: '/c' } },
      { tool: 'Read', input: { file_path: '/c' } },
    ];
    expect([...readsBeforeEdit(calls)]).toEqual([0]);
  });
});
