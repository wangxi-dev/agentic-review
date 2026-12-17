import DOMPurify from 'dompurify';

export interface MermaidBlock {
  pre: HTMLElement;
  source: string;
}

interface Mount {
  cancelled: boolean;
  generation: number;
  observer?: MutationObserver;
}

const mounts = new WeakMap<HTMLElement, Mount>();
let renderSequence = 0;

/**
 * Convert Azure DevOps Mermaid blocks (`::: mermaid ... :::` or `:::mermaid ... :::`)
 * into standard fenced `mermaid` code blocks while preserving exact line counts so
 * Markdown block comment anchors stay aligned with source line numbers.
 */
export function normalizeMermaidSyntax(markdown: string): string {
  const lines = markdown.replace(/\r\n|\r/g, '\n').split('\n');
  const out: string[] = [];
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (fenceChar) {
      out.push(line);
      const closeMatch = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }

    const openFence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (openFence && (openFence[1][0] === '~' || !openFence[2].includes('`'))) {
      fenceChar = openFence[1][0];
      fenceLen = openFence[1].length;
      out.push(line);
      continue;
    }

    const adoOpen = line.match(/^( {0,3})(:{3,})[ \t]*mermaid[ \t]*$/i);
    if (adoOpen) {
      const indent = adoOpen[1];
      const colonLen = adoOpen[2].length;
      let closeIdx = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const adoClose = lines[j].match(/^ {0,3}(:{3,})[ \t]*$/);
        if (adoClose && adoClose[1].length >= colonLen) {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx !== -1) {
        const body = lines.slice(i + 1, closeIdx);
        let maxTicks = 0;
        for (const bodyLine of body) {
          const runs = bodyLine.match(/`+/g);
          if (!runs) continue;
          for (const run of runs) {
            if (run.length > maxTicks) maxTicks = run.length;
          }
        }
        const replacementFence = '`'.repeat(Math.max(3, maxTicks + 1));
        out.push(`${indent}${replacementFence}mermaid`);
        out.push(...body);
        out.push(`${indent}${replacementFence}`);
        i = closeIdx;
        continue;
      }
    }

    out.push(line);
  }

  return out.join('\n');
}

function currentMermaidTheme(): 'dark' | 'default' {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'default';
}

function sanitizeSvg(svg: string): string {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['style'],
    FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select'],
  });
}

export function disposeMermaid(host: HTMLElement): void {
  const mount = mounts.get(host);
  if (!mount) return;
  mount.cancelled = true;
  mount.generation++;
  mount.observer?.disconnect();
  mounts.delete(host);
}

export function renderMermaidDiagrams(host: HTMLElement, blocks: MermaidBlock[]): void {
  disposeMermaid(host);
  if (!blocks.length) return;

  const mount: Mount = { cancelled: false, generation: 0 };
  mounts.set(host, mount);

  const items = blocks.map(block => {
    const wrapper = document.createElement('div');
    wrapper.className = 'mermaid-diagram';
    block.pre.before(wrapper);
    return { ...block, wrapper };
  });

  // Load Mermaid only when a Markdown preview actually contains Mermaid diagrams.
  void import('mermaid').then(async ({ default: mermaid }) => {
    if (mount.cancelled) return;

    const renderAll = async () => {
      const generation = ++mount.generation;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: currentMermaidTheme(),
        htmlLabels: false,
        flowchart: { htmlLabels: false },
        suppressErrorRendering: true,
      });

      for (const item of items) {
        if (mount.cancelled || mount.generation !== generation) return;
        const id = `mermaid-diagram-${++renderSequence}`;
        try {
          const { svg } = await mermaid.render(id, item.source.trim());
          if (mount.cancelled || mount.generation !== generation) return;
          item.wrapper.classList.remove('mermaid-failed');
          item.wrapper.innerHTML = sanitizeSvg(svg);
          item.pre.remove();
        } catch (error) {
          if (mount.cancelled || mount.generation !== generation) return;
          document.getElementById(`d${id}`)?.remove();
          const message = error instanceof Error ? error.message : String(error);
          item.wrapper.classList.add('mermaid-failed');
          item.wrapper.replaceChildren();
          const notice = document.createElement('div');
          notice.className = 'mermaid-error';
          notice.textContent = `Mermaid diagram could not be rendered: ${message}`;
          item.wrapper.append(notice);
          if (!item.pre.isConnected) item.wrapper.after(item.pre);
        }
      }
    };

    await renderAll();
    if (mount.cancelled) return;

    mount.observer = new MutationObserver(() => {
      void renderAll();
    });
    mount.observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
  }).catch(error => {
    if (mount.cancelled) return;
    const message = error instanceof Error ? error.message : String(error);
    for (const item of items) {
      item.wrapper.classList.add('mermaid-failed');
      item.wrapper.replaceChildren();
      const notice = document.createElement('div');
      notice.className = 'mermaid-error';
      notice.textContent = `Mermaid renderer failed to load: ${message}`;
      item.wrapper.append(notice);
      if (!item.pre.isConnected) item.wrapper.after(item.pre);
    }
  });
}
