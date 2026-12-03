import { describe, expect, it } from 'vitest';
import { call, getCustomMarkdown, renderMarkdown, setCustomMarkdown } from './web-bridge';
import type { Commit, FileContent, Opened, Snapshot } from './types';

describe('web sandbox bridge', () => {
  it('exposes recent commits and switches commit snapshots', async () => {
    const commits = await call<Commit[]>('list_commits');
    expect(commits.length).toBeGreaterThanOrEqual(3);

    const latest = await call<Snapshot>('review_snapshot', { mode: 'commit', revision: 'HEAD' });
    expect(latest.context.revision).toBe(commits[0].hash);
    expect(latest.context.base).toBe(commits[1].hash);

    const previous = await call<Snapshot>('review_snapshot', { mode: 'commit', revision: commits[1].hash });
    expect(previous.context.revision).toBe(commits[1].hash);
    expect(previous.context.base).toBe(commits[2].hash);
    expect(previous.files.map(f => f.path)).toContain('examples/sample.html');
  });

  it('updates markdown/compare.md from custom before/after markdown and renders comments', async () => {
    const original = getCustomMarkdown();
    try {
      setCustomMarkdown('# Old\n\nline 1\n', '# New\n\nline 2\n');
      const opened = await call<Opened>('open_repository');
      const snapshot = await call<Snapshot>('review_snapshot', { mode: 'diff' });
      const content = await call<FileContent>('read_file', {
        root: opened.root,
        path: 'markdown/compare.md',
        context: snapshot.context,
      });
      expect(content.old).toBe('# Old\n\nline 1\n');
      expect(content.new).toBe('# New\n\nline 2\n');

      const md = renderMarkdown({
        ...opened.document,
        updatedAt: '2026-10-30T10:00:00Z',
        comments: [{
          id: 'c1',
          path: 'markdown/compare.md',
          oldPath: null,
          context: snapshot.context,
          side: 'new',
          line: 3,
          endLine: null,
          text: 'Clarify line 2.',
          status: 'open',
          createdAt: '2026-10-30T10:00:00Z',
          updatedAt: '2026-10-30T10:00:00Z',
        }],
      });
      expect(md).toContain('## markdown/compare.md — L3 (new)');
      expect(md).toContain('Clarify line 2.');
    } finally {
      setCustomMarkdown(original.old, original.new);
    }
  });
});
