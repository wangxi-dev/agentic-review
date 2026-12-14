export interface MatchSpan {
  start: number;
  end: number;
}

export function findTextRanges(text: string, query: string, caseSensitive: boolean): MatchSpan[] {
  if (!query) return [];
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const spans: MatchSpan[] = [];
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    spans.push({ start: idx, end: idx + needle.length });
    pos = idx + Math.max(needle.length, 1);
  }
  return spans;
}

export interface FileFindController {
  open(initialQuery?: string): void;
  close(): void;
  refresh(): void;
  isOpen(): boolean;
}

const MAX_HIGHLIGHTS = 5000;

function unwrapMarks(root: ParentNode): void {
  const marks = root.querySelectorAll('mark.find-match');
  if (!marks.length) return;
  const parents = new Set<Node>();
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parents.add(parent);
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
  }
  for (const parent of parents) parent.normalize();
}

function highlightContainer(
  container: Element,
  query: string,
  caseSensitive: boolean,
  groups: HTMLElement[][],
): void {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const segments: { node: Text; start: number; end: number }[] = [];
  let full = '';
  let current = walker.nextNode() as Text | null;
  while (current) {
    const len = current.nodeValue?.length ?? 0;
    if (len > 0) {
      segments.push({ node: current, start: full.length, end: full.length + len });
      full += current.nodeValue!;
    }
    current = walker.nextNode() as Text | null;
  }
  if (!full) return;
  const spans = findTextRanges(full, query, caseSensitive);
  if (!spans.length) return;

  // Apply replacements from end to start so earlier text-node offsets stay valid.
  const remaining = MAX_HIGHLIGHTS - groups.length;
  const limited = spans.slice(0, Math.max(0, remaining));
  const created: HTMLElement[][] = new Array(limited.length);

  for (let m = limited.length - 1; m >= 0; m--) {
    const span = limited[m];
    const marks: HTMLElement[] = [];
    for (let s = segments.length - 1; s >= 0; s--) {
      const seg = segments[s];
      if (seg.end <= span.start || seg.start >= span.end) continue;
      const localStart = Math.max(0, span.start - seg.start);
      const localEnd = Math.min(seg.end - seg.start, span.end - seg.start);
      let target = seg.node;
      if (localEnd < (target.nodeValue?.length ?? 0)) {
        target.splitText(localEnd);
      }
      if (localStart > 0) {
        target = target.splitText(localStart);
      }
      const mark = document.createElement('mark');
      mark.className = 'find-match';
      target.parentNode?.insertBefore(mark, target);
      mark.appendChild(target);
      marks.unshift(mark);
    }
    created[m] = marks;
  }
  for (const group of created) {
    if (group.length) groups.push(group);
  }
}

export function createFileFind(options: {
  bar: HTMLElement;
  contentHost: HTMLElement;
  onRevealNode?: (node: HTMLElement) => void;
}): FileFindController {
  const { bar, contentHost, onRevealNode } = options;
  const input = bar.querySelector<HTMLInputElement>('#file-find-input')!;
  const caseToggle = bar.querySelector<HTMLButtonElement>('#file-find-case')!;
  const countEl = bar.querySelector<HTMLElement>('#file-find-count')!;
  const prevBtn = bar.querySelector<HTMLButtonElement>('#file-find-prev')!;
  const nextBtn = bar.querySelector<HTMLButtonElement>('#file-find-next')!;
  const closeBtn = bar.querySelector<HTMLButtonElement>('#file-find-close')!;

  let caseSensitive = false;
  let matches: HTMLElement[][] = [];
  let activeIndex = -1;

  function setActive(index: number, scroll: boolean): void {
    if (activeIndex >= 0 && matches[activeIndex]) {
      for (const mark of matches[activeIndex]) mark.classList.remove('find-match-current');
    }
    if (!matches.length) {
      activeIndex = -1;
      countEl.textContent = input.value ? 'No results' : '';
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      return;
    }
    activeIndex = ((index % matches.length) + matches.length) % matches.length;
    const currentMarks = matches[activeIndex];
    for (const mark of currentMarks) mark.classList.add('find-match-current');
    const first = currentMarks[0];
    onRevealNode?.(first);
    if (scroll) first.scrollIntoView({ block: 'center', inline: 'nearest' });
    countEl.textContent = `${activeIndex + 1} / ${matches.length}${matches.length >= MAX_HIGHLIGHTS ? '+' : ''}`;
    prevBtn.disabled = false;
    nextBtn.disabled = false;
  }

  function clearAllMarks(): void {
    unwrapMarks(contentHost);
    const pierreShadow = contentHost.querySelector('diffs-container')?.shadowRoot;
    if (pierreShadow) unwrapMarks(pierreShadow);
  }

  function runSearch(scroll: boolean): void {
    clearAllMarks();
    matches = [];
    activeIndex = -1;
    const query = input.value;
    if (!query || bar.hidden) {
      countEl.textContent = '';
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      return;
    }
    const containers: Element[] = [...contentHost.querySelectorAll('.code-line code, .markdown-block')];
    const pierreShadow = contentHost.querySelector('diffs-container')?.shadowRoot;
    if (pierreShadow) containers.push(...pierreShadow.querySelectorAll('[data-column-content]'));
    for (const container of containers) {
      if (matches.length >= MAX_HIGHLIGHTS) break;
      highlightContainer(container, query, caseSensitive, matches);
    }
    setActive(0, scroll);
  }

  function step(delta: number): void {
    if (!matches.length) {
      runSearch(true);
      return;
    }
    setActive(activeIndex + delta, true);
  }

  function open(initialQuery?: string): void {
    bar.hidden = false;
    if (initialQuery !== undefined) {
      input.value = initialQuery;
    } else {
      const sel = window.getSelection()?.toString().trim();
      if (sel && !sel.includes('\n') && sel.length <= 200) {
        const anchorNode = window.getSelection()?.anchorNode;
        if (anchorNode && contentHost.contains(anchorNode)) input.value = sel;
      }
    }
    input.focus();
    input.select();
    runSearch(true);
  }

  function close(): void {
    if (bar.hidden) return;
    bar.hidden = true;
    clearAllMarks();
    matches = [];
    activeIndex = -1;
    countEl.textContent = '';
  }

  input.addEventListener('input', () => runSearch(true));
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'F3') {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  });
  caseToggle.addEventListener('click', () => {
    caseSensitive = !caseSensitive;
    caseToggle.setAttribute('aria-pressed', String(caseSensitive));
    runSearch(true);
    input.focus();
  });
  prevBtn.addEventListener('click', () => step(-1));
  nextBtn.addEventListener('click', () => step(1));
  closeBtn.addEventListener('click', () => close());

  return {
    open,
    close,
    refresh: () => { if (!bar.hidden) runSearch(false); },
    isOpen: () => !bar.hidden,
  };
}
