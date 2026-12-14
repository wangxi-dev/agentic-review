import type { Commit, ContentMatch, ContentSearch, ContentSearchFile, Context, FileContent, FileEntry, FileSearch, Mode, Opened, ReviewDocument, Snapshot } from './types';
import { fileMatcher } from './files';
import sampleJs from '../examples/sample.js?raw';
import sampleMd from '../examples/sample.md?raw';
import sampleHtml from '../examples/sample.html?raw';
import sampleJson from '../examples/oneline.json?raw';

const ROOT = 'Browser sandbox (examples + Markdown diff)';
const TEMP_DIR = 'browser-session';
const COMMIT_LATEST = 'f4c9a12e8b3d7051a2c4e6f8901234567890abcd';
const COMMIT_PREVIOUS = 'a7b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const COMMIT_INITIAL = '11223344556677889900aabbccddeeff00112233';

const sampleJsBefore = `// Sample JavaScript file to exercise the code renderer.
export function debounce(fn, ms) {
  let timer;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

const greet = (name = "world") => "hello, " + name;

console.log(greet("reviewer"));
`;

const sampleMdBefore = sampleMd
  .replace('A sample document for the **agentic-review desktop app**.', 'A sample document for **agentic-review**.')
  .replace('Mermaid fences are displayed as code, not rendered as diagrams:', 'Mermaid fences are displayed as code:')
  .replace('Adding a comment saves both `agentic-review.comments.json` and `agentic-review.comments.md` in the opened Git root.', 'Adding a comment stores session feedback in temporary files.');

const sampleMdAfter = sampleMd.replace(
  'Adding a comment saves both `agentic-review.comments.json` and `agentic-review.comments.md` in the opened Git root.',
  'Adding a comment writes session feedback to temporary files that are cleared on exit.',
);

const sampleHtmlBefore = sampleHtml.replace('<h1>Sample HTML page</h1>', '<h1>HTML preview</h1>');

let customMarkdown = {
  old: sampleMdBefore,
  new: sampleMdAfter,
};

let lastDocument: ReviewDocument = {
  schemaVersion: 1,
  root: ROOT,
  updatedAt: '',
  comments: [],
};

const workingFiles: FileEntry[] = [
  { path: 'markdown/compare.md', oldPath: null, status: 'M' },
  { path: 'examples/sample.js', oldPath: null, status: 'M' },
  { path: 'examples/sample.html', oldPath: null, status: 'M' },
  { path: 'examples/oneline.json', oldPath: null, status: 'A' },
];

const commits: Commit[] = [
  { hash: COMMIT_LATEST, subject: 'Refine debounce helper and preview docs', author: 'Reviewer', date: '2026-10-30T10:00:00Z' },
  { hash: COMMIT_PREVIOUS, subject: 'Add sandboxed HTML and JSON examples', author: 'Reviewer', date: '2026-10-29T16:30:00Z' },
  { hash: COMMIT_INITIAL, subject: 'Initial review examples', author: 'Reviewer', date: '2026-10-28T09:15:00Z' },
];

function mdEscape(value: string): string {
  return value.replace(/[&<>\r\n\\`*_[\]#|]/g, ch => {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    if (ch === '\r' || ch === '\n') return ' ';
    return `\\${ch}`;
  });
}

function literalText(text: string): string {
  const maxRun = text.split(/[^`]+/).reduce((max, run) => Math.max(max, run.length), 0);
  const fence = '`'.repeat(Math.max(maxRun, 2) + 1);
  return `${fence}text\n${text}\n${fence}\n`;
}

export function renderMarkdown(doc: ReviewDocument): string {
  let result = `# Review comments\n\nRepository: ${mdEscape(doc.root)}\n\nUpdated: ${mdEscape(doc.updatedAt)}\n\n${doc.comments.length} comment(s). Line numbers refer to the recorded review snapshot, not necessarily the current working tree.\n`;
  for (const c of doc.comments) {
    const mode = c.context.mode === 'commit' ? 'Git commit' : c.context.mode === 'folder' ? 'Full folder' : 'Git diff';
    const anchor = c.line !== null
      ? (c.endLine && c.endLine !== c.line ? `L${c.line}–L${c.endLine}` : `L${c.line}`)
      : (c.quote ? 'HTML selection' : 'File');
    result += `\n## ${mdEscape(c.path)} — ${anchor} (${c.side})\n\n- Status: ${c.status}\n- Review: ${mode}\n- Anchor: ${anchor} (${c.side})\n- Revision: ${c.context.revision ?? 'working tree'}\n- Base: ${c.context.base ?? 'empty tree'}\n- ID: ${mdEscape(c.id)}\n- Created: ${mdEscape(c.createdAt)}\n- Updated: ${mdEscape(c.updatedAt)}\n\n`;
    if (c.oldPath) result += `Previous path: ${mdEscape(c.oldPath)}\n\n`;
    if (c.quote) result += `Selected HTML text:\n\n${literalText(c.quote)}\n`;
    result += literalText(c.text);
  }
  return result;
}

export function getCustomMarkdown(): { old: string; new: string } {
  return { ...customMarkdown };
}

export function setCustomMarkdown(oldText: string, newText: string): void {
  customMarkdown = { old: oldText, new: newText };
}

function downloadFile(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadComments(format: 'md' | 'json'): void {
  if (format === 'md') {
    downloadFile('agentic-review.comments.md', renderMarkdown(lastDocument), 'text/markdown;charset=utf-8');
  } else {
    downloadFile('agentic-review.comments.json', JSON.stringify(lastDocument, null, 2) + '\n', 'application/json;charset=utf-8');
  }
}

function folderEntries(directory: string): FileEntry[] {
  const allPaths = workingFiles.map(file => file.path);
  const prefix = directory ? `${directory}/` : '';
  const names = [...new Set(
    allPaths
      .filter(path => path.startsWith(prefix))
      .map(path => prefix + path.slice(prefix.length).split('/')[0]),
  )];
  return names
    .map(path => ({ path, oldPath: null, status: '', directory: allPaths.some(item => item.startsWith(`${path}/`)) }))
    .sort((a, b) => Number(b.directory) - Number(a.directory) || a.path.localeCompare(b.path));
}

function readExample(path: string, context: Context): FileContent {
  let old: string | null = null;
  let next: string | null = null;
  if (path === 'markdown/compare.md') {
    old = customMarkdown.old;
    next = customMarkdown.new;
  } else if (path === 'examples/sample.js') {
    old = sampleJsBefore;
    next = sampleJs;
  } else if (path === 'examples/sample.html') {
    old = sampleHtmlBefore;
    next = sampleHtml;
  } else if (path === 'examples/oneline.json') {
    old = null;
    next = sampleJson;
  }
  if (context.mode === 'folder') {
    old = null;
  } else if (context.mode === 'commit') {
    if (context.revision === COMMIT_PREVIOUS) {
      if (path === 'examples/sample.html') { old = null; next = sampleHtmlBefore; }
      if (path === 'examples/oneline.json') { old = null; next = sampleJson; }
    } else if (context.revision === COMMIT_INITIAL) {
      old = null;
      if (path === 'examples/sample.js') next = sampleJsBefore;
      if (path === 'markdown/compare.md') next = sampleMdBefore;
    }
  }
  return { old, new: next, oldNotice: null, newNotice: null, oldImage: null, newImage: null };
}

export async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (command === 'startup_path') return ROOT as T;
  if (command === 'open_repository') {
    lastDocument = { schemaVersion: 1, root: ROOT, updatedAt: '', comments: [] };
    return { root: ROOT, tempDir: TEMP_DIR, document: structuredClone(lastDocument) } satisfies Opened as T;
  }
  if (command === 'list_commits') return commits as T;
  if (command === 'list_folder') return folderEntries(String(args.directory ?? '')) as T;
  if (command === 'search_files') {
    const matcher = fileMatcher(String(args.query ?? ''));
    const files = workingFiles.filter(file => matcher(file.path)).map(file => ({ path: file.path, oldPath: null, status: '' }));
    return { files, truncated: false } satisfies FileSearch as T;
  }
  if (command === 'search_content') {
    const query = String(args.query ?? '').trim().toLowerCase();
    const context = args.context as Context;
    if (!query) return { results: [], totalMatches: 0, truncated: false } satisfies ContentSearch as T;
    const filesForContext: FileEntry[] = context.mode === 'commit'
      ? (context.revision === COMMIT_PREVIOUS
        ? [{ path: 'examples/sample.html', oldPath: null, status: 'A' }, { path: 'examples/oneline.json', oldPath: null, status: 'A' }]
        : [{ path: 'examples/sample.js', oldPath: null, status: 'M' }, { path: 'markdown/compare.md', oldPath: null, status: 'M' }])
      : context.mode === 'folder'
        ? workingFiles.map(file => ({ path: file.path, oldPath: null, status: '' }))
        : workingFiles;
    const results: ContentSearchFile[] = [];
    let totalMatches = 0;
    for (const file of filesForContext) {
      const content = readExample(file.path, context);
      const source = file.status === 'D' ? content.old : content.new;
      if (!source) continue;
      const matches: ContentMatch[] = [];
      let moreMatches = 0;
      const lines = source.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].toLowerCase().includes(query)) continue;
        totalMatches++;
        if (matches.length < 20) matches.push({ line: i + 1, text: lines[i].trim().slice(0, 160) });
        else moreMatches++;
      }
      if (matches.length) results.push({ file, matches, moreMatches });
    }
    return { results, totalMatches, truncated: false } satisfies ContentSearch as T;
  }
  if (command === 'review_snapshot') {
    const mode = args.mode as Mode;
    if (mode === 'folder') {
      return { context: { mode: 'folder', base: COMMIT_LATEST, revision: null }, files: folderEntries('') } satisfies Snapshot as T;
    }
    if (mode === 'commit') {
      const requested = String(args.revision ?? 'HEAD');
      const rev = requested === 'HEAD' ? COMMIT_LATEST : requested;
      if (rev === COMMIT_LATEST) {
        return {
          context: { mode: 'commit', revision: COMMIT_LATEST, base: COMMIT_PREVIOUS },
          files: [
            { path: 'examples/sample.js', oldPath: null, status: 'M' },
            { path: 'markdown/compare.md', oldPath: null, status: 'M' },
          ],
        } satisfies Snapshot as T;
      }
      if (rev === COMMIT_PREVIOUS) {
        return {
          context: { mode: 'commit', revision: COMMIT_PREVIOUS, base: COMMIT_INITIAL },
          files: [
            { path: 'examples/sample.html', oldPath: null, status: 'A' },
            { path: 'examples/oneline.json', oldPath: null, status: 'A' },
          ],
        } satisfies Snapshot as T;
      }
      if (rev === COMMIT_INITIAL) {
        return {
          context: { mode: 'commit', revision: COMMIT_INITIAL, base: null },
          files: [
            { path: 'examples/sample.js', oldPath: null, status: 'A' },
            { path: 'markdown/compare.md', oldPath: null, status: 'A' },
          ],
        } satisfies Snapshot as T;
      }
      throw `Unknown revision: ${requested}`;
    }
    return {
      context: { mode: 'diff', base: COMMIT_LATEST, revision: null },
      files: workingFiles,
    } satisfies Snapshot as T;
  }
  if (command === 'read_file') {
    return readExample(String(args.path), args.context as Context) as T;
  }
  if (command === 'comments_markdown') {
    return renderMarkdown(args.document as ReviewDocument) as T;
  }
  if (command === 'save_comments') {
    lastDocument = structuredClone(args.document as ReviewDocument);
    return [`${TEMP_DIR}/agentic-review.comments.json`, `${TEMP_DIR}/agentic-review.comments.md`] as T;
  }
  throw new Error(`Unsupported command in web mode: ${command}`);
}

export async function pickFolder(): Promise<string | null> {
  return null;
}

export async function pickFile(): Promise<string | null> {
  return null;
}

export async function ask(message: string): Promise<boolean> {
  return window.confirm(message);
}

export async function handleClose(_check: () => Promise<boolean>): Promise<void> {
  // Browser tab lifecycle handles closing.
}
