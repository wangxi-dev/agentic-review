function readSetting(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function saveSetting(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* The controls still work for this session. */ }
}

function sidePanel(id: 'files' | 'comments', label: string, direction: 1 | -1) {
  const panel = document.getElementById(`${id}-panel`)!;
  const handle = document.getElementById(`${id}-splitter`)!;
  const toggle = document.getElementById(`${id}-toggle`)!;
  const widthKey = `agentic-review.${id}-width.v1`, hiddenKey = `agentic-review.${id}-hidden.v1`;
  const min = parseFloat(getComputedStyle(panel).minWidth);
  const stored = Number(readSetting(widthKey));
  const preferred = Number.isSafeInteger(stored) && stored >= min ? stored : null;
  function setHidden(hidden: boolean): void {
    panel.hidden = handle.hidden = hidden;
    toggle.setAttribute('aria-expanded', String(!hidden));
    toggle.title = `${hidden ? 'Show' : 'Hide'} ${label} panel`;
    toggle.setAttribute('aria-label', toggle.title);
  }
  setHidden(readSetting(hiddenKey) === 'true');
  handle.setAttribute('aria-valuemin', String(min));
  return { panel, handle, toggle, direction, min, max: min, preferred, widthKey, hiddenKey, setHidden };
}
type Side = ReturnType<typeof sidePanel>;
const widthOf = (el: HTMLElement) => el.getBoundingClientRect().width;
const setWidth = (side: Side, width: number | null) => { side.panel.style.flexBasis = width === null ? '' : `${width}px`; };

export function connectSidePanels(): void {
  const sides = [sidePanel('files', 'Files', 1), sidePanel('comments', 'Comments', -1)];
  const workspace = sides[0].panel.parentElement!;
  const viewer = workspace.querySelector<HTMLElement>('.viewer-panel')!;
  const viewerMin = parseFloat(getComputedStyle(viewer).minWidth);
  let drag: { side: Side; id: number; x: number; width: number } | null = null;

  function updateRanges(): void {
    const spare = Math.max(0, widthOf(viewer) - viewerMin);
    for (const side of sides) {
      if (side.panel.hidden) continue;
      const width = widthOf(side.panel);
      side.max = Math.max(side.min, Math.floor(width + spare));
      side.handle.setAttribute('aria-valuemax', String(side.max));
      side.handle.setAttribute('aria-valuenow', String(Math.round(width)));
      side.handle.setAttribute('aria-valuetext', `${Math.round(width)} pixels`);
    }
  }
  // Flex fits both preferences (or CSS defaults) into the window. Freeze the
  // resulting widths so a drag takes space only from the viewer, not its sibling.
  function fitToWindow(): void {
    for (const side of sides) setWidth(side, side.preferred);
    const widths = sides.map(side => widthOf(side.panel));
    sides.forEach((side, i) => { if (!side.panel.hidden) setWidth(side, widths[i]); });
    updateRanges();
  }
  function adjust(side: Side, wanted: number, save: boolean): void {
    const width = Math.max(side.min, Math.min(side.max, Math.round(wanted)));
    setWidth(side, width);
    if (save) {
      side.preferred = width;
      saveSetting(side.widthKey, String(width));
    }
    updateRanges();
  }
  function reset(side: Side): void {
    side.preferred = null;
    saveSetting(side.widthKey, null);
    fitToWindow();
  }
  function endDrag(): void {
    if (!drag) return;
    const { side, id } = drag;
    drag = null;
    side.handle.classList.remove('dragging');
    if (side.handle.hasPointerCapture(id)) side.handle.releasePointerCapture(id);
  }

  fitToWindow();
  let lastWidth = workspace.clientWidth;
  new ResizeObserver(() => {
    if (lastWidth === workspace.clientWidth) return;
    lastWidth = workspace.clientWidth;
    endDrag();
    fitToWindow(); // Keep unclamped preferences for when space becomes available again.
  }).observe(workspace);

  for (const side of sides) {
    const { handle, toggle, direction } = side;
    toggle.addEventListener('click', () => {
      endDrag();
      side.setHidden(!side.panel.hidden);
      saveSetting(side.hiddenKey, side.panel.hidden ? 'true' : null);
      fitToWindow();
    });
    handle.addEventListener('pointerdown', event => {
      if (drag || !event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      drag = { side, id: event.pointerId, x: event.clientX, width: widthOf(side.panel) };
      handle.classList.add('dragging');
    });
    handle.addEventListener('pointermove', event => {
      if (drag?.side === side && drag.id === event.pointerId) adjust(side, drag.width + direction * (event.clientX - drag.x), false);
    });
    handle.addEventListener('pointerup', event => {
      if (drag?.side !== side || drag.id !== event.pointerId) return;
      if (event.clientX !== drag.x) adjust(side, drag.width + direction * (event.clientX - drag.x), true);
      else { setWidth(side, drag.width); updateRanges(); }
      endDrag();
    });
    handle.addEventListener('lostpointercapture', event => {
      if (drag?.side !== side || drag.id !== event.pointerId) return;
      setWidth(side, drag.width); // The OS cancelled the gesture: discard its preview.
      endDrag();
      updateRanges();
    });
    handle.addEventListener('dblclick', () => reset(side));
    handle.addEventListener('keydown', event => {
      if (drag || event.altKey || event.ctrlKey || event.metaKey) return;
      switch (event.key) {
        case 'ArrowLeft': adjust(side, widthOf(side.panel) - direction * 16, true); break;
        case 'ArrowRight': adjust(side, widthOf(side.panel) + direction * 16, true); break;
        case 'Home': adjust(side, side.min, true); break;
        case 'End': adjust(side, side.max, true); break;
        case 'Enter': reset(side); break;
        default: return;
      }
      event.preventDefault();
    });
  }
}
