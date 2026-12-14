import { describe, expect, it } from 'vitest';
import { computeFoldRanges } from './folding';

describe('computeFoldRanges', () => {
  it('folds TypeScript classes, functions, and multiline comments while ignoring braces in strings', () => {
    const lines = [
      '/* block',
      '   comment */',
      'export class Demo {',
      '  run() {',
      '    const text = "ignore { this }";',
      '    return text;',
      '  }',
      '}',
    ];
    expect(computeFoldRanges(lines, 'src/demo.ts')).toEqual([
      { start: 0, end: 1 },
      { start: 2, end: 7 },
      { start: 3, end: 6 },
    ]);
  });

  it('folds Python functions and classes by indentation', () => {
    const lines = [
      'class Service:',
      '    def compute(self, x):',
      '        if x > 0:',
      '            return x',
      '        return 0',
      '',
      'def standalone():',
      '    return 42',
    ];
    expect(computeFoldRanges(lines, 'app.py')).toEqual([
      { start: 0, end: 4 },
      { start: 1, end: 4 },
      { start: 2, end: 3 },
      { start: 6, end: 7 },
    ]);
  });

  it('folds HTML elements while skipping void tags', () => {
    const lines = [
      '<div>',
      '  <img src="a.png">',
      '  <section>',
      '    <p>Hello</p>',
      '  </section>',
      '</div>',
    ];
    expect(computeFoldRanges(lines, 'page.html')).toEqual([
      { start: 0, end: 5 },
      { start: 2, end: 4 },
    ]);
  });

  it('folds Markdown headings and fenced code blocks', () => {
    const lines = [
      '# Title',
      'Intro',
      '## Section A',
      '```ts',
      'const a = 1;',
      '```',
      '## Section B',
      'Body B',
    ];
    expect(computeFoldRanges(lines, 'README.md')).toEqual([
      { start: 0, end: 7 },
      { start: 2, end: 5 },
      { start: 3, end: 5 },
      { start: 6, end: 7 },
    ]);
  });
});
