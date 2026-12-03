import { downloadComments, getCustomMarkdown, setCustomMarkdown } from './web-bridge';

function createEl<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function mountWebMode(reloadCurrentDiff: () => Promise<void>): void {
  const badge = document.querySelector<HTMLElement>('.local-badge');
  if (badge) badge.textContent = 'WEB DEMO';

  const openButton = document.getElementById('open-folder');
  if (openButton) openButton.hidden = true;

  const repoBar = document.querySelector('.repository-bar');
  if (repoBar) {
    const banner = createEl('section', 'web-banner');
    banner.setAttribute('aria-label', 'Web demo controls');

    const summary = createEl('div', 'web-banner-summary');
    const text = createEl('span', '', '');
    const backLink = createEl('a', 'web-home-link', '← Overview');
    backLink.href = './index.html';
    text.append(
      backLink,
      ' · Interactive browser demo on sample files. Desktop EXE reviews real local Git repositories.',
    );
    const toggleBtn = createEl('button', '', 'Edit Markdown diff');
    toggleBtn.type = 'button';
    toggleBtn.id = 'toggle-markdown-editor';
    toggleBtn.setAttribute('aria-expanded', 'false');

    const downloadMd = createEl('button', '', 'Download Markdown');
    downloadMd.type = 'button';
    downloadMd.id = 'download-comments-md';
    downloadMd.addEventListener('click', () => downloadComments('md'));

    const downloadJson = createEl('button', '', 'Download JSON');
    downloadJson.type = 'button';
    downloadJson.id = 'download-comments-json';
    downloadJson.addEventListener('click', () => downloadComments('json'));

    const actions = createEl('div', 'web-banner-actions');
    actions.append(toggleBtn, downloadMd, downloadJson);
    summary.append(text, actions);

    const editor = createEl('div', 'web-markdown-editor');
    editor.id = 'markdown-diff-editor';
    editor.hidden = true;

    const current = getCustomMarkdown();
    const fields = createEl('div', 'web-markdown-fields');

    const oldWrap = createEl('label', 'web-markdown-field', 'Before (Markdown)');
    const oldInput = createEl('textarea');
    oldInput.id = 'web-md-old';
    oldInput.rows = 8;
    oldInput.value = current.old;
    oldWrap.append(oldInput);

    const newWrap = createEl('label', 'web-markdown-field', 'After (Markdown)');
    const newInput = createEl('textarea');
    newInput.id = 'web-md-new';
    newInput.rows = 8;
    newInput.value = current.new;
    newWrap.append(newInput);

    fields.append(oldWrap, newWrap);

    const editorActions = createEl('div', 'web-markdown-actions');
    const applyBtn = createEl('button', 'primary', 'Apply to markdown/compare.md');
    applyBtn.type = 'button';
    applyBtn.id = 'apply-markdown-diff';
    applyBtn.addEventListener('click', () => {
      setCustomMarkdown(oldInput.value, newInput.value);
      editor.hidden = true;
      toggleBtn.setAttribute('aria-expanded', 'false');
      void reloadCurrentDiff();
    });
    editorActions.append(applyBtn);

    editor.append(fields, editorActions);
    banner.append(summary, editor);
    repoBar.after(banner);

    toggleBtn.addEventListener('click', () => {
      const opening = editor.hidden;
      if (opening) {
        const latest = getCustomMarkdown();
        oldInput.value = latest.old;
        newInput.value = latest.new;
      }
      editor.hidden = !opening;
      toggleBtn.setAttribute('aria-expanded', String(opening));
    });
  }

  const exportBtn = document.getElementById('export');
  if (exportBtn) {
    exportBtn.textContent = 'Download comments';
  }
}
