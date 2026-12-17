// Replaces only the native IPC adapter in browser tests; the production app has no mock mode.
const root = 'C:\\review-fixture';
const hash = 'a'.repeat(40);
const previous = 'b'.repeat(40);
const initial = 'c'.repeat(40);
const imageFixtures = {}; // Populated by the test harness from actual image files.
const blank = () => ({ schemaVersion: 1, root, updatedAt: '', comments: [] });
let saved = blank();
window.testSaved = saved;
window.testCalls = [];
export async function call(command, args = {}) {
  window.testCalls.push({ command, args: structuredClone(args) });
  if (command === 'startup_path') return new URLSearchParams(location.search).get('startup') ? root : null;
  if (command === 'open_repository') {
    saved = blank();
    window.testSaved = saved;
    return { root, initialFile: new URLSearchParams(location.search).get('file'), document: saved };
  }
  if (command === 'list_commits') return [
    { hash, subject: 'Fixture commit', author: 'Reviewer', date: '2026-10-30' },
    { hash: previous, subject: 'Earlier commit', author: 'Reviewer', date: '2026-10-29' },
    { hash: initial, subject: 'Initial commit', author: 'Reviewer', date: '2026-10-28' },
  ];
  const folderFiles = [
    'src/main.ts', 'src/service.ts', 'docs/readme.md', 'docs/mermaid.md', 'examples/page.html',
    'images/sample.png', 'images/sample.jpg', 'images/sample.webp', 'images/invalid.png',
    'config/data.json', 'config/bad.json', 'root.json', 'scratch/deep/file.txt',
  ];
  if (command === 'list_folder' || (command === 'review_snapshot' && args.mode === 'folder')) {
    const prefix = args.directory ? args.directory + '/' : '';
    const paths = [...new Set(folderFiles.filter(path => path.startsWith(prefix)).map(path => prefix + path.slice(prefix.length).split('/')[0]))];
    const files = paths.map(path => ({ path, directory: folderFiles.some(f => f.startsWith(path + '/')), oldPath: null, status: '' }));
    return command === 'list_folder' ? files : { context: { mode: 'folder', base: hash, revision: null }, files };
  }
  if (command === 'search_files') {
    const { fileMatcher } = await import('/src/files.ts');
    return { files: folderFiles.filter(fileMatcher(args.query)).map(path => ({ path, oldPath: null, status: '' })), truncated: false };
  }
  if (command === 'search_content') {
    const query = String(args.query ?? '').trim().toLowerCase();
    if (!query) return { results: [], totalMatches: 0, truncated: false };
    const ctx = args.context;
    const files = ctx.mode === 'folder'
      ? folderFiles.filter(p => !p.startsWith('images/')).map(path => ({ path, oldPath: null, status: '' }))
      : [
        { path: 'src/main.ts', oldPath: null, status: 'M' },
        { path: 'docs/readme.md', oldPath: null, status: 'A' },
        { path: 'examples/page.html', oldPath: null, status: 'A' },
        { path: 'gone.ts', oldPath: null, status: 'D' },
        ...(ctx.mode === 'diff' ? [{ path: 'scratch.txt', oldPath: null, status: '?' }] : []),
      ];
    const results = [];
    let totalMatches = 0;
    for (const file of files) {
      const content = await call('read_file', { root: args.root, path: file.path, oldPath: file.oldPath, context: ctx });
      const text = file.status === 'D' ? content.old : content.new;
      if (!text) continue;
      const matches = [];
      let moreMatches = 0;
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].toLowerCase().includes(query)) continue;
        totalMatches++;
        if (matches.length < 20) matches.push({ line: i + 1, text: lines[i].trim() });
        else moreMatches++;
      }
      if (matches.length) results.push({ file, matches, moreMatches });
    }
    return { results, totalMatches, truncated: false };
  }
  if (command === 'review_snapshot') {
    if (args.revision === 'invalid') throw 'Unknown revision';
    const commitRev = args.mode === 'commit' ? (args.revision === 'HEAD' || !args.revision ? hash : args.revision) : null;
    const commitBase = commitRev === hash ? previous : commitRev === previous ? initial : null;
    return {
      context: { mode: args.mode, revision: commitRev, base: args.mode === 'commit' ? commitBase : hash },
      files: [
        { path: 'src/main.ts', oldPath: null, status: args.mode === 'folder' ? '' : 'M' },
        { path: 'docs/readme.md', oldPath: null, status: 'A' },
        { path: 'examples/page.html', oldPath: null, status: 'A' },
        { path: 'gone.ts', oldPath: null, status: 'D' },
        ...(args.mode === 'diff' ? [{ path: 'scratch', oldPath: null, status: '?', directory: true }, { path: 'scratch.txt', oldPath: null, status: '?' }] : []),
        { path: 'images/sample.png', oldPath: null, status: 'M' },
        { path: 'images/sample.jpg', oldPath: null, status: 'A' },
        { path: 'images/sample.webp', oldPath: null, status: 'A' },
        { path: 'images/deleted.png', oldPath: null, status: 'D' },
        { path: 'images/invalid.png', oldPath: null, status: 'A' },
      ].filter(f => args.mode !== 'folder' || f.status !== 'D'),
    };
  }
  if (command === 'read_file') {
    if (args.path.startsWith('images/')) {
      const name = args.path.split('/').pop();
      return {
        old: null, new: null, oldNotice: null,
        newNotice: name === 'invalid.png' ? 'Invalid image header' : null,
        oldImage: args.context.mode !== 'folder' && ['sample.png', 'deleted.png'].includes(name) ? imageFixtures['sample.png'] : null,
        newImage: name === 'deleted.png' || name === 'invalid.png' ? null : imageFixtures[name === 'sample.png' && args.context.mode !== 'commit' ? 'changed.png' : name],
      };
    }
    let old = '/* multiline\ncomment */\nconst value = 1;\nconsole.log(value);\n';
    let next = '/* multiline\ncomment */\nconst value = 2;\nconsole.log(value);\n';
    if (args.path === 'src/service.ts') {
      old = null;
      next = 'export class ReviewService {\n  compute(input: number) {\n    const targetToken = input * 2;\n    return targetToken;\n  }\n}\n';
    }
    if (args.path === 'docs/mermaid.md') {
      old = null;
      next = [
        '# Mermaid Preview',
        '',
        '```mermaid',
        'flowchart LR',
        '    Start --> Finish',
        '```',
        '',
        '::: mermaid',
        'sequenceDiagram',
        '    Alice->>Bob: Hello ADO',
        ':::',
        '',
        ':::mermaid',
        'flowchart LR',
        '    Broken -->',
        ':::',
      ].join('\n');
    } else if (args.path.endsWith('.md')) { old = null; next = '# Hello review\n\nA **rendered** paragraph.\n\n```ts\nconst value = 2;\n```\n'; }
    if (args.path.endsWith('.html')) { old = null; next = '<html><head><style>h1{color:purple}</style></head><body><h1>HTML preview</h1><script>parent.window.compromised=true</script><img src="https://evil.invalid/beacon" onerror="parent.window.compromised=true"><a href="https://evil.invalid/">Bad navigation</a></body></html>'; }
    if (args.path.endsWith('.json')) { old = null; next = args.path.endsWith('bad.json') ? '{invalid' : '{"big":9007199254740993,"nested":{"items":[1,2]},"text":"hello"}'; }
    if (args.path === 'gone.ts') next = null;
    if (args.path === 'scratch.txt') old = null;
    if (args.path.endsWith('main.ts') && window.testNewlineMode) {
      if (window.testNewlineMode === 'only') next = old;
      next = next?.replace(/\n/g, '\r\n') ?? null;
    }
    if (args.context.mode === 'folder') old = null;
    if (args.context.mode === 'commit' && args.path.endsWith('main.ts')) {
      if (args.context.revision === previous) {
        old = 'const initial = true;\n';
        next = 'const earlier = true;\n';
      } else {
        next = 'const historical = true;\n';
      }
    }
    return { old, new: next, oldNotice: null, newNotice: null, oldImage: null, newImage: null };
  }
  if (command === 'comments_markdown') {
    return '# Review comments\n\nRepository: ' + args.document.root + '\n\n' + args.document.comments.map(c =>
      `## ${c.path} (${c.side})\nStatus: ${c.status}\nReview: ${c.context.mode}\n${c.quote ? 'Selected HTML text:\n' + c.quote + '\n' : ''}${c.text}\n`).join('\n');
  }
  if (command === 'feedback_enabled') return new URLSearchParams(location.search).has('agent');
  if (command === 'send_feedback') {
    if (window.failFeedback) throw 'Agent disconnected';
    return;
  }
  throw new Error('Unexpected command: ' + command);
}
export async function pickFolder() { return root; }
export async function pickFile() { return null; }
export async function ask() { return window.testConfirm !== false; }
export async function handleClose(check) { window.testClose = check; }
