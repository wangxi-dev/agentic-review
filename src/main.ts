import { call, pickFolder, pickFile, ask, handleClose } from './bridge';
import { element, canPreview, isImage, renderContent, foldAll, unfoldAll, unfoldLine, unfoldNode, hasFoldRanges } from './render';
import { connectAppearanceControls } from './appearance';
import { connectSidePanels } from './side-panels';
import { createFileFind } from './file-find';
import { disposePierre, parseDiffStyle, selectPierre, type DiffStyle } from './pierre';
import { connectIcons, fileIcon, icon } from './icons';
import { fileMatcher, fileStatus } from './files';
import { anchorLabel, contextLabel, sameContext } from './types';
import type { Anchor, Commit, ContentSearch, Context, FileContent, FileEntry, FileSearch, Mode, Opened, ReviewComment, ReviewDocument, SearchMode, Snapshot, View } from './types';
import './styles.css';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
let documentData: ReviewDocument | null = null;
let snapshot: Snapshot | null = null;
let selected: FileEntry | null = null;
let content: FileContent | null = null;
let view: View = 'source';
let diffStyle: DiffStyle = 'unified';
try {
  diffStyle = parseDiffStyle(localStorage.getItem('agentic-review.diff-style') ?? localStorage.getItem('agentic-review.diff-renderer'));
} catch { /* Session defaults. */ }
let anchor: Anchor = { side: 'new', line: null, endLine: null };
let editing: string | null = null;
let busy = false;
let dirty = false;
let mode: Mode = 'diff';
let singleFileMode = false;
let showIgnored = false;
const optedInIgnoredFolders = new Set<string>();
let activeContext: Context | null = null;
const folders = new Map<string, FileEntry[]>();
const expandedFolders = new Set<string>();
let searchMode: SearchMode = 'name';
let searchResult: FileSearch | null = null;
let contentSearchResult: ContentSearch | null = null;
let searchVersion = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searching = false;
const draft = () => $('comment-text') as HTMLTextAreaElement;
const fileFind = createFileFind({
  bar: $('file-find-bar'),
  contentHost: $('content'),
  onRevealNode: node => unfoldNode($('content'), node),
});

function showError(error: unknown): void {
  $('error-text').textContent = String(error);
  $('error').hidden = false;
}
function controls(): void {
  const opened = !!documentData;
  $('open-folder').toggleAttribute('disabled', busy);
  $('open-file')?.toggleAttribute('disabled', busy);
  $('export').toggleAttribute('disabled', busy || !opened);
  $('copy-comments').toggleAttribute('disabled', busy || !opened);
  $('copy-export-path').toggleAttribute('disabled', busy);
  $('refresh').toggleAttribute('disabled', busy || !opened);
  $<HTMLInputElement>('file-filter').disabled = busy || !opened || singleFileMode;
  document.querySelectorAll<HTMLButtonElement>('[data-search-mode]').forEach(button => {
    button.disabled = busy || !opened || singleFileMode;
    const active = button.dataset.searchMode === searchMode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(button => {
    button.disabled = busy || !opened || singleFileMode;
    button.classList.toggle('active', button.dataset.mode === mode);
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  });
  const toggleIgnored = $('toggle-ignored');
  if (toggleIgnored) {
    toggleIgnored.hidden = !opened || mode !== 'folder' || singleFileMode;
    toggleIgnored.toggleAttribute('disabled', busy);
    toggleIgnored.setAttribute('aria-pressed', String(showIgnored));
  }
  $('revision-form').hidden = mode !== 'commit' || singleFileMode;
  $('revision-form').querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>('input,button,select').forEach(node => { node.disabled = busy; });
  draft().disabled = busy || !selected;
  $('add-comment').toggleAttribute('disabled', busy || !selected);
  $('add-comment').textContent = editing ? 'Save edit' : 'Add comment';
  $('cancel-edit').hidden = !editing;
  for (const id of ['files', 'content', 'comment-list', 'view-tabs', 'clear-anchor', 'cancel-edit']) $(id).inert = busy;
  document.body.classList.toggle('busy', busy);
}
async function run(action: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  $('error').hidden = true;
  controls();
  try { await action(); } catch (error) { showError(error); }
  finally { busy = false; controls(); }
}
async function persist(showPaths = false): Promise<void> {
  if (!documentData) return;
  if (import.meta.env.MODE === 'web' && showPaths) {
    const { downloadComments } = await import('./web-bridge');
    downloadComments('md');
    $('save-status').textContent = `Downloaded ${documentData.comments.length} comment(s) · Markdown`;
    return;
  }
  $('save-status').textContent = 'Saving comments…';
  try {
    const paths = await call<string[]>('save_comments', { document: documentData });
    const markdownPath = paths.find(path => path.endsWith('.md')) ?? '';
    const jsonPath = paths.find(path => path.endsWith('.json')) ?? '';
    $<HTMLInputElement>('markdown-path').value = markdownPath;
    $<HTMLInputElement>('json-path').value = jsonPath;
    $('export-location').textContent = markdownPath;
    $('export-location').title = paths.join('\n');
    if (showPaths) $('export-result').hidden = false;
    dirty = false;
    $('save-status').textContent = `Saved ${documentData.comments.length} comment(s) · temporary JSON + Markdown`;
  } catch (error) {
    dirty = true;
    $('save-status').textContent = 'Not saved · use Export comments to retry';
    throw error;
  }
}
async function canNavigate(): Promise<boolean> {
  if (dirty) await persist();
  if (draft().value.trim() && !(await ask('Discard the comment draft before navigating?'))) return false;
  resetDraft();
  return true;
}
function resetDraft(): void {
  draft().value = '';
  editing = null;
  anchor = { side: 'new', line: null, endLine: null };
  updateAnchor();
}
function updateAnchor(): void {
  $('anchor-label').textContent = anchorLabel(anchor);
  selectPierre($('content'), anchor);
  document.querySelectorAll<HTMLElement>('#content [data-old], #content [data-new]').forEach(row => {
    const line = Number(row.dataset[anchor.side]);
    row.classList.toggle('selected-line', anchor.line !== null && line >= anchor.line && line <= (anchor.endLine ?? anchor.line));
  });
}
function currentComments(): ReviewComment[] {
  return documentData?.comments.filter(c => c.path === selected?.path && activeContext && sameContext(c.context, activeContext)) ?? [];
}
function drawContent(): void {
  if (!selected || !content || !activeContext) return;
  renderContent($('content'), { path: selected.path, view, diffStyle, content, comments: currentComments(), onAnchor: (next, shift) => {
    if (editing) return;
    if (shift && anchor.line !== null && next.line !== null && anchor.side === next.side) {
      anchor = { side: next.side, line: Math.min(anchor.line, next.line), endLine: Math.max(anchor.line, next.line) };
    } else { anchor = next; }
    updateAnchor();
    if (!$('comments-panel').hidden) draft().focus();
  } });
  updateAnchor();
  drawTabs();
  fileFind.refresh();
}
function drawTabs(): void {
  const tabs = $('view-tabs');
  tabs.replaceChildren();
  if (!selected || !activeContext) return;
  const noDiff = activeContext.mode === 'folder' || singleFileMode || !!selected.ignored;
  const views: View[] = isImage(selected.path)
    ? (noDiff ? ['preview'] : ['diff', 'preview'])
    : (noDiff ? ['source'] : ['diff', 'source']);
  if (!isImage(selected.path) && canPreview(selected.path)) views.push('preview');
  for (const name of views) {
    const label = name === 'source' ? 'Raw' : name[0].toUpperCase() + name.slice(1);
    const button = element('button', view === name ? 'active' : '', label);
    button.prepend(icon(name === 'diff' ? 'diff' : name === 'preview' ? 'preview' : 'source'));
    button.setAttribute('aria-pressed', String(view === name));
    button.addEventListener('click', () => { view = name; drawContent(); });
    tabs.append(button);
  }
  if (view === 'diff' && !isImage(selected.path)) {
    const label = element('label', 'renderer-control', 'Layout');
    const select = element('select');
    select.setAttribute('aria-label', 'Diff layout');
    for (const [value, text] of [['unified', 'Unified'], ['split', 'Split']]) {
      const option = element('option', '', text);
      option.value = value;
      select.append(option);
    }
    select.value = diffStyle;
    select.addEventListener('change', () => {
      diffStyle = parseDiffStyle(select.value);
      try { localStorage.setItem('agentic-review.diff-style', diffStyle); } catch { /* Session-only preference. */ }
      drawContent();
    });
    label.append(select);
    tabs.append(label);
  }
  if (/\.json$/i.test(selected.path)) {
    const button = element('button', view === 'pretty' ? 'active' : '', view === 'pretty' ? 'Original JSON' : 'Prettify JSON');
    button.setAttribute('aria-pressed', String(view === 'pretty'));
    button.title = 'Format JSON for viewing without changing the file. Use Source for line comments.';
    button.addEventListener('click', () => { view = view === 'pretty' ? 'source' : 'pretty'; drawContent(); });
    tabs.append(button);
  }
  if (!isImage(selected.path) && (view === 'source' || view === 'pretty') && hasFoldRanges($('content'))) {
    const foldBtn = element('button', 'toolbar-action', 'Fold all');
    foldBtn.type = 'button';
    foldBtn.title = 'Collapse all foldable code blocks';
    foldBtn.addEventListener('click', () => foldAll($('content')));
    const unfoldBtn = element('button', 'toolbar-action', 'Unfold all');
    unfoldBtn.type = 'button';
    unfoldBtn.title = 'Expand all collapsed code blocks';
    unfoldBtn.addEventListener('click', () => unfoldAll($('content')));
    tabs.append(foldBtn, unfoldBtn);
  }
  if (!isImage(selected.path)) {
    const findBtn = element('button', `toolbar-action${fileFind.isOpen() ? ' active' : ''}`, 'Find');
    findBtn.type = 'button';
    findBtn.title = 'Search in this file (Ctrl+F)';
    findBtn.addEventListener('click', () => fileFind.open());
    tabs.append(findBtn);
  }
}
function fileButton(file: FileEntry): HTMLButtonElement {
  const button = element('button', `file ${selected?.path === file.path ? 'active' : ''}${file.ignored ? ' ignored' : ''}`);
  button.title = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
  button.dataset.path = file.path;
  const status = fileStatus(file.status);
  const marker = element('span', `file-status status-${file.status}`, status.symbol);
  marker.title = status.label;
  marker.setAttribute('aria-label', status.label);
  const basenameStart = file.path.lastIndexOf('/') + 1;
  const name = element('span', 'file-name', file.path.slice(basenameStart));
  button.append(marker, fileIcon(file.path), name);
  if (file.ignored) button.append(element('span', 'ignored-tag', 'ignored'));
  const count = documentData?.comments.filter(c => c.path === file.path).length ?? 0;
  if (count) button.append(element('span', 'comment-dot', String(count)));
  button.addEventListener('click', () => void run(async () => { if (await canNavigate()) await openFile(file); }));
  return button;
}
function loadFolderChildren(file: FileEntry, children: HTMLElement): void {
  const root = documentData?.root;
  const current = snapshot;
  if (!root) return;
  children.replaceChildren(element('div', 'empty-small', 'Loading…'));
  const includeIgnored = showIgnored && (!file.ignored || optedInIgnoredFolders.has(file.path));
  void call<FileEntry[]>('list_folder', { root, directory: file.path, includeIgnored }).then(entries => {
    if (snapshot !== current) return;
    folders.set(file.path, entries);
    children.replaceChildren();
    drawFolder(children, entries);
    if (!entries.length) children.append(element('div', 'empty-small', 'Empty folder.'));
  }).catch(error => {
    if (snapshot !== current) return;
    children.replaceChildren(element('div', 'empty-small', 'Could not load folder. Collapse and expand to retry.'));
    showError(error);
  });
}
function drawFolder(host: HTMLElement, files: FileEntry[]): void {
  for (const file of files) {
    if (!file.directory) { host.append(fileButton(file)); continue; }
    const group = element('details', `file-group lazy-folder${file.ignored ? ' ignored' : ''}`);
    const summary = element('summary', '', file.path.split('/').pop()!);
    summary.prepend(icon('folder'));
    if (file.ignored) summary.append(element('span', 'ignored-tag', 'ignored'));
    summary.dataset.directory = file.path;
    group.open = expandedFolders.has(file.path);
    const children = element('div', 'folder-children');
    group.append(summary, children);
    const renderChildren = () => {
      children.replaceChildren();
      if (file.ignored && !optedInIgnoredFolders.has(file.path)) {
        const optIn = element('button', 'ignored-folder-action', 'Load gitignored folder…');
        optIn.type = 'button';
        optIn.addEventListener('click', () => {
          optedInIgnoredFolders.add(file.path);
          loadFolderChildren(file, children);
        });
        children.append(optIn);
        return;
      }
      if (folders.has(file.path)) {
        drawFolder(children, folders.get(file.path)!);
        if (!folders.get(file.path)!.length) children.append(element('div', 'empty-small', 'Empty folder.'));
        return;
      }
      loadFolderChildren(file, children);
    };
    if (group.open) renderChildren();
    group.addEventListener('toggle', () => {
      if (!group.isConnected) return;
      if (!group.open) { expandedFolders.delete(file.path); return; }
      expandedFolders.add(file.path);
      renderChildren();
    });
    host.append(group);
  }
}
function highlightedSnippet(snippet: string, query: string): HTMLElement {
  const span = element('span', 'search-match-text');
  const lower = snippet.toLowerCase();
  const needle = query.toLowerCase();
  let pos = 0;
  while (needle && pos < snippet.length) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) {
      span.append(snippet.slice(pos));
      return span;
    }
    if (idx > pos) span.append(snippet.slice(pos, idx));
    span.append(element('mark', '', snippet.slice(idx, idx + needle.length)));
    pos = idx + needle.length;
  }
  if (pos < snippet.length) span.append(snippet.slice(pos));
  return span;
}

function jumpToFileLine(file: FileEntry, line: number): void {
  void run(async () => {
    if (!(await canNavigate())) return;
    await openFile(file);
    if (view !== 'source') {
      view = 'source';
      drawContent();
    }
    const side = file.status === 'D' ? 'old' : 'new';
    unfoldLine($('content'), line);
    const target = document.querySelector<HTMLElement>(`#content [data-${side}="${line}"]`)
      ?? document.querySelector<HTMLElement>(`#content .code-line[data-line-index="${line - 1}"]`);
    if (target) {
      target.scrollIntoView({ block: 'center' });
      target.classList.remove('search-highlight-line');
      void target.offsetWidth;
      target.classList.add('search-highlight-line');
    }
  });
}

function drawContentSearchResults(host: HTMLElement, query: string): void {
  if (searching) {
    $('file-count').textContent = '…';
    host.append(element('div', 'empty-small', mode === 'folder' ? 'Searching file contents…' : 'Searching changed file contents…'));
    return;
  }
  const results = contentSearchResult?.results ?? [];
  const total = contentSearchResult?.totalMatches ?? 0;
  $('file-count').textContent = `${total}${contentSearchResult?.truncated ? '+' : ''}`;
  if (contentSearchResult?.truncated) {
    host.append(element('div', 'notice', 'Showing the first 500 matches. Refine your search.'));
  }
  if (!results.length) {
    host.append(element('div', 'empty-small', 'No content matches found.'));
    return;
  }
  for (const item of results) {
    const details = element('details', 'file-group search-result-group');
    details.open = true;
    const summary = element('summary', 'search-result-summary');
    const status = fileStatus(item.file.status);
    if (item.file.status) {
      const marker = element('span', `file-status status-${item.file.status}`, status.symbol);
      marker.title = status.label;
      summary.append(marker);
    }
    summary.append(fileIcon(item.file.path));
    const slash = item.file.path.lastIndexOf('/');
    const nameWrap = element('span', 'search-file-label');
    nameWrap.append(element('span', 'file-name', item.file.path.slice(slash + 1)));
    if (slash >= 0) nameWrap.append(element('span', 'search-file-dir', item.file.path.slice(0, slash)));
    summary.append(nameWrap, element('span', 'badge search-match-count', String(item.matches.length + item.moreMatches)));
    summary.title = item.file.path;
    details.append(summary);

    const list = element('div', 'search-matches');
    for (const match of item.matches) {
      const btn = element('button', 'search-match');
      btn.type = 'button';
      btn.dataset.path = item.file.path;
      btn.dataset.line = String(match.line);
      btn.title = `${item.file.path}:${match.line}`;
      btn.append(element('span', 'search-match-line', `L${match.line}`), highlightedSnippet(match.text, query));
      btn.addEventListener('click', () => jumpToFileLine(item.file, match.line));
      list.append(btn);
    }
    if (item.moreMatches > 0) {
      list.append(element('div', 'search-more', `+${item.moreMatches} more match${item.moreMatches === 1 ? '' : 'es'} in this file`));
    }
    details.append(list);
    host.append(details);
  }
}

function drawFiles(): void {
  const host = $('files');
  host.replaceChildren();
  const filter = $<HTMLInputElement>('file-filter').value.trim();
  if (searchMode === 'content' && filter) {
    drawContentSearchResults(host, filter);
    return;
  }
  if (mode === 'folder' && !filter) {
    $('file-count').textContent = String(snapshot?.files.length ?? 0);
    drawFolder(host, snapshot?.files ?? []);
    if (!snapshot?.files.length) host.append(element('div', 'empty-small', 'No files to review.'));
    return;
  }
  if (mode === 'folder' && searching) {
    $('file-count').textContent = '…';
    host.append(element('div', 'empty-small', 'Searching filenames…'));
    return;
  }
  const matches = fileMatcher(filter);
  const files = mode === 'folder' ? searchResult?.files ?? [] : snapshot?.files.filter(file => matches(file.path)) ?? [];
  $('file-count').textContent = mode === 'folder' ? `${files.length}${searchResult?.truncated ? '+' : ''}` : String(snapshot?.files.length ?? 0);
  if (mode === 'folder' && searchResult?.truncated) host.append(element('div', 'notice', 'Showing the first 500 matches. Refine your search.'));
  if (!files.length) {
    host.append(element('div', 'empty-small', filter ? 'No files match your filter.' : mode === 'diff' ? 'Working tree is clean.' : 'No files to review.'));
    return;
  }
  // Group full paths by directory. Nested groups can be collapsed without rebuilding the list.
  const groups = new Map<string, HTMLElement>();
  for (const file of files) {
    if (file.directory) { drawFolder(host, [file]); continue; }
    const slash = file.path.lastIndexOf('/');
    const directory = slash < 0 ? '.' : file.path.slice(0, slash);
    let group = groups.get(directory);
    if (!group) {
      const details = element('details', 'file-group');
      details.open = true;
      const summary = element('summary', '', directory === '.' ? 'Repository root' : directory);
      summary.prepend(icon('folder'));
      details.append(summary);
      group = element('div');
      details.append(group);
      host.append(details);
      groups.set(directory, group);
    }
    group.append(fileButton(file));
  }
}
async function openFile(file: FileEntry, context = snapshot?.context): Promise<void> {
  if (!documentData || !context) return;
  const effectiveContext: Context = singleFileMode || file.ignored ? { mode: 'folder', base: null, revision: null } : context;
  const result = await call<FileContent>('read_file', { root: documentData.root, path: file.path, oldPath: file.oldPath, context: effectiveContext });
  selected = file;
  content = result;
  activeContext = effectiveContext;
  const noDiff = effectiveContext.mode === 'folder' || singleFileMode || !!file.ignored;
  view = canPreview(file.path) ? 'preview' : noDiff ? 'source' : 'diff';
  $('file-path').textContent = file.path;
  $('file-path').title = file.path;
  $('file-meta').hidden = false;
  $('file-meta').textContent = `${singleFileMode ? 'Single file' : contextLabel(effectiveContext)}${file.ignored ? ' · Gitignored' : ''}${file.oldPath ? ` · Renamed from ${file.oldPath}` : ''}${file.status === 'D' ? ' · Deleted' : ''}`;
  drawFiles(); drawContent(); drawComments();
}
function clearFile(message: string): void {
  fileFind.close();
  disposePierre($('content'));
  selected = null; content = null; activeContext = null;
  $('file-path').textContent = 'Review workspace';
  $('file-meta').hidden = true;
  $('view-tabs').replaceChildren();
  $('content').replaceChildren(element('div', 'empty', message));
  drawComments();
}
async function loadSnapshot(nextMode = mode): Promise<void> {
  if (!documentData) return;
  const effectiveMode: Mode = singleFileMode ? 'folder' : nextMode;
  const next = await call<Snapshot>('review_snapshot', {
    root: documentData.root, mode: effectiveMode,
    revision: effectiveMode === 'commit' ? $<HTMLInputElement>('revision').value.trim() || 'HEAD' : null,
  });
  if (effectiveMode === 'folder' && showIgnored && !singleFileMode) {
    next.files = await call<FileEntry[]>('list_folder', { root: documentData.root, directory: '', includeIgnored: true });
  }
  const previous = selected?.path;
  searchVersion++;
  clearTimeout(searchTimer);
  searching = false;
  searchResult = null;
  contentSearchResult = null;
  folders.clear();
  expandedFolders.clear();
  optedInIgnoredFolders.clear();
  snapshot = next;
  mode = effectiveMode;
  if (mode === 'commit' && next.context.revision) {
    const select = $<HTMLSelectElement>('commit-select');
    if ([...select.options].some(option => option.value === next.context.revision)) select.value = next.context.revision;
  }
  $('context-label').textContent = singleFileMode ? 'Single file' : contextLabel(next.context);
  if (searchMode === 'content') {
    $<HTMLInputElement>('file-filter').placeholder = mode === 'folder' ? 'Search in all files…' : 'Search in changed files…';
  }
  $('files-note').textContent = singleFileMode ? 'Single-file review · raw and preview modes' : mode === 'folder' ? 'Expand folders · search filenames or content (Ctrl+Shift+F)' : mode === 'commit' ? 'Committed snapshot · search changed filenames or content' : 'Staged + unstaged + untracked · search changed files or content';
  clearFile(next.files.length ? 'Select a file to begin reviewing.' : mode === 'diff' ? 'Nothing to review — your working tree is clean.' : 'No files in this review.');
  drawFiles();
  const file = mode === 'folder' ? undefined : next.files.find(f => !f.directory && f.path === previous) ?? next.files.find(f => !f.directory);
  if (file) await openFile(file);
  if ($<HTMLInputElement>('file-filter').value.trim()) filterFiles();
}
async function refreshCommits(): Promise<void> {
  if (!documentData) return;
  const commits = await call<Commit[]>('list_commits', { root: documentData.root });
  $('commits').replaceChildren(...commits.map(commit => {
    const option = element('option');
    option.value = commit.hash;
    option.label = `${commit.hash.slice(0, 8)} · ${commit.subject} · ${commit.author} · ${commit.date.slice(0, 10)}`;
    return option;
  }));
  const select = $<HTMLSelectElement>('commit-select');
  select.replaceChildren(...commits.map(commit => {
    const option = element('option', '', `${commit.hash.slice(0, 8)} · ${commit.subject} (${commit.author}, ${commit.date.slice(0, 10)})`);
    option.value = commit.hash;
    return option;
  }));
  select.hidden = !commits.length;
  if (snapshot?.context.mode === 'commit' && snapshot.context.revision && commits.some(commit => commit.hash === snapshot!.context.revision)) {
    select.value = snapshot.context.revision;
  }
}
async function openRepository(path: string): Promise<void> {
  if (!(await canNavigate())) return;
  const opened = await call<Opened>('open_repository', { path });
  documentData = opened.document;
  dirty = false;
  snapshot = null;
  singleFileMode = !!opened.singleFile;
  showIgnored = false;
  optedInIgnoredFolders.clear();
  mode = singleFileMode || opened.initialFile ? 'folder' : 'diff';
  clearFile('Loading…');
  $('root').textContent = opened.root;
  $('root').title = opened.root;
  $('export-result').hidden = true;
  if (import.meta.env.MODE === 'web') {
    $('export-location').textContent = 'Browser memory · Copy or download comments before leaving';
    $('export-location').title = $('export-location').textContent;
    $('save-status').textContent = 'Browser sandbox · comments stay in memory';
  } else {
    const separator = opened.tempDir.includes('\\') ? '\\' : '/';
    $('export-location').textContent = `${opened.tempDir.replace(/[\\/]$/, '')}${separator}agentic-review.comments.md`;
    $('export-location').title = `${$('export-location').textContent} (cleared on shutdown)`;
    $('save-status').textContent = 'Temporary session · comments cleared on exit';
  }
  $<HTMLInputElement>('file-filter').value = '';
  $<HTMLInputElement>('revision').value = 'HEAD';
  await loadSnapshot(singleFileMode || opened.initialFile ? 'folder' : 'diff');
  if (opened.initialFile) await openFile({ path: opened.initialFile, oldPath: null, status: '' });
  if (!singleFileMode) await refreshCommits();
}
const chooseFolder = () => void run(async () => { const path = await pickFolder(); if (path) await openRepository(path); });
const chooseFile = () => void run(async () => { const path = await pickFile(); if (path) await openRepository(path); });

async function changeComments(change: () => void): Promise<void> {
  if (!documentData) return;
  change();
  documentData.updatedAt = new Date().toISOString();
  dirty = true;
  drawComments(); drawFiles(); drawContent();
  await persist();
}
function drawComments(): void {
  const list = $('comment-list');
  list.replaceChildren();
  const all = documentData?.comments ?? [];
  $('comment-count').textContent = String(all.length);
  const comments = $<HTMLSelectElement>('comment-scope').value === 'all' ? all : all.filter(c => c.path === selected?.path);
  if (!comments.length) list.append(element('div', 'empty-small', 'No comments yet. Read, select a line, and leave a note.'));
  for (const comment of comments) {
    const card = element('article', `comment-card ${comment.status}`);
    const heading = element('button', 'comment-anchor', `${comment.path} · ${anchorLabel(comment)}`);
    heading.title = 'Open the file and recorded review context';
    heading.addEventListener('click', () => void run(async () => {
      if (!(await canNavigate())) return;
      await openFile({ path: comment.path, oldPath: comment.oldPath, status: '' }, comment.context);
      anchor = { side: comment.side, line: comment.line, endLine: comment.endLine, quote: comment.quote };
      if (comment.quote) view = 'preview';
      else if (comment.line !== null) view = comment.side === 'old' && content?.new !== null ? 'diff' : 'source';
      drawContent();
      if (comment.line !== null) unfoldLine($('content'), comment.line);
      const target = document.querySelector<HTMLElement>(`#content [data-${comment.side}="${comment.line}"]`);
      target?.scrollIntoView({ block: 'center' });
    }));
    card.append(heading, element('div', 'comment-context', contextLabel(comment.context)), element('p', 'comment-body', comment.text));
    const actions = element('div', 'comment-actions');
    const status = element('button', 'status-button', comment.status === 'open' ? '○ Open' : '✓ Resolved');
    status.title = 'Toggle resolved status';
    status.addEventListener('click', () => void run(() => changeComments(() => {
      comment.status = comment.status === 'open' ? 'resolved' : 'open';
      comment.updatedAt = new Date().toISOString();
    })));
    const edit = element('button', '', 'Edit');
    edit.addEventListener('click', () => void run(async () => {
      if (!(await canNavigate())) return;
      await openFile({ path: comment.path, oldPath: comment.oldPath, status: '' }, comment.context);
      editing = comment.id;
      anchor = { side: comment.side, line: comment.line, endLine: comment.endLine, quote: comment.quote };
      draft().value = comment.text;
      updateAnchor();
      // Focus after run() re-enables the form.
      setTimeout(() => draft().focus(), 0);
    }));
    const remove = element('button', 'delete-comment', 'Delete');
    remove.addEventListener('click', () => void run(async () => {
      if (!(await ask('Delete this comment?'))) return;
      await changeComments(() => {
        documentData!.comments = documentData!.comments.filter(c => c.id !== comment.id);
        if (editing === comment.id) resetDraft();
      });
    }));
    actions.append(status, element('span', 'spacer'), edit, remove);
    card.append(actions);
    if (!activeContext || !sameContext(comment.context, activeContext)) card.append(element('div', 'comment-context', 'From another review snapshot · click to open'));
    list.append(card);
  }
}

connectAppearanceControls();
connectSidePanels();
connectIcons();
if (import.meta.env.MODE === 'web') {
  void import('./web-mode').then(({ mountWebMode }) => {
    mountWebMode(async () => {
      await run(async () => {
        if (mode !== 'diff') await loadSnapshot('diff');
        const target = snapshot?.files.find(file => file.path === 'markdown/compare.md');
        if (target) {
          await openFile(target);
          view = 'diff';
          drawTabs();
          drawContent();
        }
      });
    });
  });
}
$('open-folder')?.addEventListener('click', chooseFolder);
$('open-file')?.addEventListener('click', chooseFile);
$('toggle-ignored')?.addEventListener('click', () => void run(async () => {
  if (!documentData || mode !== 'folder' || singleFileMode) return;
  showIgnored = !showIgnored;
  optedInIgnoredFolders.clear();
  folders.clear();
  expandedFolders.clear();
  if (snapshot) {
    snapshot.files = await call<FileEntry[]>('list_folder', { root: documentData.root, directory: '', includeIgnored: showIgnored });
    drawFiles();
  }
}));
$('welcome-open')?.addEventListener('click', chooseFolder);
$('dismiss-error').addEventListener('click', () => { $('error').hidden = true; });
$('export').addEventListener('click', () => void run(() => persist(true)));
$('dismiss-export').addEventListener('click', () => { $('export-result').hidden = true; });
$('copy-export-path').addEventListener('click', () => void run(async () => {
  await navigator.clipboard.writeText($<HTMLInputElement>('markdown-path').value);
  $('save-status').textContent = 'Markdown file path copied';
}));
$('copy-comments').addEventListener('click', () => void run(async () => {
  if (!documentData) return;
  const markdown = await call<string>('comments_markdown', { document: documentData });
  await navigator.clipboard.writeText(markdown);
  $('save-status').textContent = `Copied all ${documentData.comments.length} comment(s) · Markdown`;
}));
$('refresh').addEventListener('click', () => void run(async () => { if (await canNavigate()) { await loadSnapshot(); await refreshCommits(); } }));
function setSearchMode(next: SearchMode): void {
  if (searchMode === next) return;
  searchMode = next;
  const input = $<HTMLInputElement>('file-filter');
  if (searchMode === 'content') {
    input.placeholder = mode === 'folder' ? 'Search in all files…' : 'Search in changed files…';
    input.title = 'Search inside file contents (case-insensitive)';
  } else {
    input.placeholder = 'Search files… e.g. *.json';
    input.title = 'Search filenames or paths. Use * for any characters and ? for one character.';
  }
  controls();
  filterFiles();
}
document.querySelectorAll<HTMLButtonElement>('[data-search-mode]').forEach(button => {
  button.addEventListener('click', () => setSearchMode(button.dataset.searchMode as SearchMode));
});
function filterFiles(): void {
  clearTimeout(searchTimer);
  const version = ++searchVersion;
  const query = $<HTMLInputElement>('file-filter').value.trim();
  searchResult = null;
  contentSearchResult = null;
  if (searchMode === 'content') {
    searching = !!query && !!snapshot;
    drawFiles();
    if (!searching || !documentData || !snapshot) return;
    const root = documentData.root;
    const context = snapshot.context;
    searchTimer = setTimeout(() => {
      void call<ContentSearch>('search_content', { root, query, context }).then(result => {
        if (version !== searchVersion) return;
        contentSearchResult = result;
        searching = false;
        drawFiles();
      }).catch(error => {
        if (version !== searchVersion) return;
        searching = false;
        drawFiles();
        showError(error);
      });
    }, 250);
    return;
  }
  searching = mode === 'folder' && !!query;
  drawFiles();
  if (!searching || !documentData) return;
  const root = documentData.root;
  searchTimer = setTimeout(() => {
    void call<FileSearch>('search_files', { root, query }).then(result => {
      if (version !== searchVersion) return;
      searchResult = result;
      searching = false;
      drawFiles();
    }).catch(error => {
      if (version !== searchVersion) return;
      searching = false;
      drawFiles();
      showError(error);
    });
  }, 200);
}
$('file-filter').addEventListener('input', filterFiles);
$('comment-scope').addEventListener('change', drawComments);
$('clear-anchor').addEventListener('click', () => { if (!editing) { anchor = { side: 'new', line: null, endLine: null }; updateAnchor(); } });
$('cancel-edit').addEventListener('click', () => { resetDraft(); controls(); });
document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(button => {
  button.addEventListener('click', () => void run(async () => { if (await canNavigate()) await loadSnapshot(button.dataset.mode as Mode); }));
});
$('revision-form').addEventListener('submit', event => {
  event.preventDefault();
  void run(async () => { if (await canNavigate()) await loadSnapshot('commit'); });
});
$('commit-select').addEventListener('change', () => {
  const select = $<HTMLSelectElement>('commit-select');
  if (!select.value) return;
  const previousRevision = snapshot?.context.revision ?? '';
  void run(async () => {
    if (!(await canNavigate())) {
      if (previousRevision) select.value = previousRevision;
      return;
    }
    $<HTMLInputElement>('revision').value = select.value;
    await loadSnapshot('commit');
  });
});
$('comment-form').addEventListener('submit', event => {
  event.preventDefault();
  void run(async () => {
    const text = draft().value.trim();
    if (!text || !documentData || !selected || !activeContext) return;
    await changeComments(() => {
      const now = new Date().toISOString();
      const existing = documentData!.comments.find(c => c.id === editing);
      if (existing) { existing.text = text; existing.updatedAt = now; }
      else documentData!.comments.push({ id: crypto.randomUUID(), path: selected!.path, oldPath: selected!.oldPath, context: { ...activeContext! }, ...anchor, text, status: 'open', createdAt: now, updatedAt: now });
      resetDraft();
    });
  });
});
draft().addEventListener('keydown', event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') $('comment-form').dispatchEvent(new Event('submit', { cancelable: true })); });
document.addEventListener('keydown', event => {
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'o') { event.preventDefault(); chooseFolder(); }
  if (mod && event.key.toLowerCase() === 's') { event.preventDefault(); void run(() => persist(true)); }
  if (mod && event.shiftKey && event.key.toLowerCase() === 'f') {
    if (documentData && !singleFileMode) {
      event.preventDefault();
      if ($('files-panel').hidden) $('files-toggle').click();
      setSearchMode('content');
      const input = $<HTMLInputElement>('file-filter');
      input.focus();
      input.select();
    }
    return;
  }
  if (mod && !event.shiftKey && event.key.toLowerCase() === 'f') {
    if (selected && !isImage(selected.path)) {
      event.preventDefault();
      fileFind.open();
    }
    return;
  }
  if (event.key === 'Escape' && fileFind.isOpen()) {
    event.preventDefault();
    fileFind.close();
  }
});

controls();
void handleClose(async () => {
  if (busy) { showError('Please wait for the current operation to finish before closing.'); return false; }
  if (dirty || draft().value.trim()) return ask('There are unsaved comments or an unfinished draft. Close and discard them?');
  return true;
}).catch(showError);
void run(async () => {
  const path = await call<string | null>('startup_path');
  if (path) await openRepository(path);
});
