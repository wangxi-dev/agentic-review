import { describe, expect, it } from 'vitest';
import { marked } from 'marked';
import { normalizeMermaidSyntax } from './mermaid';

describe('normalizeMermaidSyntax', () => {
  it('converts Azure DevOps ::: mermaid blocks into mermaid code fences with identical line counts', () => {
    const input = [
      '# Diagram',
      '',
      '::: mermaid',
      'flowchart LR',
      '    A --> B',
      ':::',
      '',
      'After block',
    ].join('\n');

    const output = normalizeMermaidSyntax(input);
    expect(output).toBe([
      '# Diagram',
      '',
      '```mermaid',
      'flowchart LR',
      '    A --> B',
      '```',
      '',
      'After block',
    ].join('\n'));
    expect(output.split('\n')).toHaveLength(input.split('\n').length);
  });

  it('supports compact :::mermaid, case-insensitive tag, and CRLF line endings', () => {
    const input = ':::MERMAID  \r\ngraph TD\r\n  X --> Y\r\n:::  ';
    const output = normalizeMermaidSyntax(input);
    expect(output).toBe('```mermaid\ngraph TD\n  X --> Y\n```');
  });

  it('preserves GitHub mermaid fences alongside Azure DevOps blocks and keeps line anchors exact', () => {
    const input = [
      'Intro',
      '',
      '```mermaid',
      'flowchart LR',
      '    A --> B',
      '```',
      '',
      '::: mermaid',
      'sequenceDiagram',
      '    Alice->>Bob: Hi',
      ':::',
      '',
      'Outro',
    ].join('\n');

    const tokens = marked.lexer(normalizeMermaidSyntax(input));
    const blocks: { type: string; lang?: string; line: number }[] = [];
    let line = 1;
    for (const token of tokens) {
      const start = line;
      line += (token.raw.match(/\n/g) ?? []).length;
      if (token.type === 'space') continue;
      blocks.push({
        type: token.type,
        lang: token.type === 'code' ? token.lang : undefined,
        line: start,
      });
    }

    expect(blocks).toEqual([
      { type: 'paragraph', lang: undefined, line: 1 },
      { type: 'code', lang: 'mermaid', line: 3 },
      { type: 'code', lang: 'mermaid', line: 8 },
      { type: 'paragraph', lang: undefined, line: 13 },
    ]);
  });

  it('does not transform ::: mermaid inside an existing fenced code block', () => {
    const input = [
      '```markdown',
      '::: mermaid',
      'graph TD',
      '  A --> B',
      ':::',
      '```',
      '',
      '~~~markdown',
      ':::mermaid',
      'graph LR',
      '  C --> D',
      ':::',
      '~~~',
    ].join('\n');

    expect(normalizeMermaidSyntax(input)).toBe(input);
  });

  it('uses a longer backtick fence when the mermaid body contains triple backticks', () => {
    const input = [
      '::: mermaid',
      'flowchart LR',
      '    A["```code```"] --> B',
      ':::',
    ].join('\n');

    expect(normalizeMermaidSyntax(input)).toBe([
      '````mermaid',
      'flowchart LR',
      '    A["```code```"] --> B',
      '````',
    ].join('\n'));
  });

  it('leaves unclosed ::: mermaid blocks and non-mermaid ADO containers untouched', () => {
    const unclosed = '::: mermaid\ngraph TD\n  A --> B';
    expect(normalizeMermaidSyntax(unclosed)).toBe(unclosed);

    const otherContainer = '::: note\nSome callout text\n:::';
    expect(normalizeMermaidSyntax(otherContainer)).toBe(otherContainer);
  });
});
