export interface FoldRange {
  /** 0-indexed opening line that remains visible when collapsed. */
  start: number;
  /** 0-indexed closing line (inclusive) that is hidden when collapsed. */
  end: number;
}

const INDENT_EXTS = new Set(['py', 'yml', 'yaml', 'toml', 'rb', 'sh', 'bash', 'ps1']);
const MARKUP_EXTS = new Set(['html', 'htm', 'xhtml', 'xml', 'svg', 'vue']);
const MARKDOWN_EXTS = new Set(['md', 'markdown']);
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

function dedupeByStart(ranges: FoldRange[]): FoldRange[] {
  const byStart = new Map<number, number>();
  for (const r of ranges) {
    if (r.end <= r.start) continue;
    const prev = byStart.get(r.start);
    if (prev === undefined || r.end > prev) byStart.set(r.start, r.end);
  }
  return [...byStart.entries()]
    .map(([start, end]) => ({ start, end }))
    .sort((a, b) => a.start - b.start);
}

function foldBraces(lines: string[]): FoldRange[] {
  const ranges: FoldRange[] = [];
  const stack: { ch: '{' | '['; line: number }[] = [];
  let inBlockComment = false;
  let blockCommentStart = -1;
  let inTemplate = false;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    let quote: "'" | '"' | null = null;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const next = line[i + 1];

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          if (lineIdx > blockCommentStart) {
            ranges.push({ start: blockCommentStart, end: lineIdx });
          }
          i++;
        }
        continue;
      }

      if (inTemplate) {
        if (ch === '\\') { i++; continue; }
        if (ch === '`') { inTemplate = false; }
        continue;
      }

      if (quote) {
        if (ch === '\\') { i++; continue; }
        if (ch === quote) { quote = null; }
        continue;
      }

      if (ch === '/' && next === '/') break;
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        blockCommentStart = lineIdx;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '`') { inTemplate = true; continue; }

      if (ch === '{' || ch === '[') {
        stack.push({ ch, line: lineIdx });
      } else if (ch === '}' || ch === ']') {
        const expected = ch === '}' ? '{' : '[';
        for (let s = stack.length - 1; s >= 0; s--) {
          if (stack[s].ch === expected) {
            const opened = stack[s];
            stack.length = s;
            if (lineIdx > opened.line) {
              ranges.push({ start: opened.line, end: lineIdx });
            }
            break;
          }
        }
      }
    }
  }
  return dedupeByStart(ranges);
}

function lineIndent(line: string): number {
  let indent = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') indent++;
    else if (line[i] === '\t') indent += 4;
    else break;
  }
  return indent;
}

function foldIndentation(lines: string[]): FoldRange[] {
  const ranges: FoldRange[] = [];
  const nonEmpty: { index: number; indent: number }[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    nonEmpty.push({ index: i, indent: lineIndent(lines[i]) });
  }

  for (let i = 0; i < nonEmpty.length - 1; i++) {
    const current = nonEmpty[i];
    if (nonEmpty[i + 1].indent <= current.indent) continue;
    let lastInBlock = nonEmpty[i + 1].index;
    for (let j = i + 2; j < nonEmpty.length; j++) {
      if (nonEmpty[j].indent <= current.indent) break;
      lastInBlock = nonEmpty[j].index;
    }
    if (lastInBlock > current.index) {
      ranges.push({ start: current.index, end: lastInBlock });
    }
  }
  return dedupeByStart(ranges);
}

function foldMarkup(lines: string[]): FoldRange[] {
  const ranges: FoldRange[] = [];
  const stack: { tag: string; line: number }[] = [];
  let inComment = false;
  let commentStart = -1;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    let pos = 0;
    while (pos < line.length) {
      if (inComment) {
        const end = line.indexOf('-->', pos);
        if (end === -1) break;
        inComment = false;
        if (lineIdx > commentStart) ranges.push({ start: commentStart, end: lineIdx });
        pos = end + 3;
        continue;
      }
      const lt = line.indexOf('<', pos);
      if (lt === -1) break;
      if (line.startsWith('<!--', lt)) {
        inComment = true;
        commentStart = lineIdx;
        pos = lt + 4;
        continue;
      }
      const gt = line.indexOf('>', lt + 1);
      if (gt === -1) break;
      const inside = line.slice(lt + 1, gt).trim();
      pos = gt + 1;
      if (!inside || inside.startsWith('!') || inside.startsWith('?')) continue;
      if (inside.endsWith('/')) continue;
      if (inside.startsWith('/')) {
        const tag = inside.slice(1).trim().split(/\s/)[0].toLowerCase();
        for (let s = stack.length - 1; s >= 0; s--) {
          if (stack[s].tag === tag) {
            const opened = stack[s];
            stack.length = s;
            if (lineIdx > opened.line) ranges.push({ start: opened.line, end: lineIdx });
            break;
          }
        }
      } else {
        const tag = inside.split(/[\s/>]/)[0].toLowerCase();
        if (tag && !VOID_TAGS.has(tag)) stack.push({ tag, line: lineIdx });
      }
    }
  }
  return dedupeByStart(ranges);
}

function foldMarkdown(lines: string[]): FoldRange[] {
  const ranges: FoldRange[] = [];
  const headings: { level: number; line: number }[] = [];
  let fenceChar: '`' | '~' | null = null;
  let fenceStart = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();
    if (fenceChar) {
      if (trimmed.startsWith(fenceChar.repeat(3))) {
        if (i > fenceStart) ranges.push({ start: fenceStart, end: i });
        fenceChar = null;
      }
      continue;
    }
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      fenceChar = trimmed[0] as '`' | '~';
      fenceStart = i;
      continue;
    }
    const match = /^(#{1,6})\s/.exec(trimmed);
    if (match) {
      const level = match[1].length;
      while (headings.length && headings[headings.length - 1].level >= level) {
        const prev = headings.pop()!;
        let end = i - 1;
        while (end > prev.line && !lines[end].trim()) end--;
        if (end > prev.line) ranges.push({ start: prev.line, end });
      }
      headings.push({ level, line: i });
    }
  }

  let lastNonEmpty = lines.length - 1;
  while (lastNonEmpty >= 0 && !lines[lastNonEmpty].trim()) lastNonEmpty--;
  while (headings.length) {
    const prev = headings.pop()!;
    if (lastNonEmpty > prev.line) ranges.push({ start: prev.line, end: lastNonEmpty });
  }
  return dedupeByStart(ranges);
}

export function computeFoldRanges(lines: string[], path: string): FoldRange[] {
  if (lines.length < 2) return [];
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  if (MARKDOWN_EXTS.has(ext)) return foldMarkdown(lines);
  if (MARKUP_EXTS.has(ext)) return foldMarkup(lines);
  if (INDENT_EXTS.has(ext)) return foldIndentation(lines);
  return foldBraces(lines);
}
