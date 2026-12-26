import type { RenderMessage } from '@vchernoy/remark-active';
import { lineStarts } from '../editor/goto-line';

type Mark = { severity: 'error' | 'warning'; count: number };

/** The same logical source line and UTF-16 position conventions as the Problems links. */
export function sourceLineMarks(lines: number, messages: readonly RenderMessage[]): Map<number, Mark> {
  const marks = new Map<number, Mark>();
  for (const { line, severity } of messages) {
    if (line === undefined || !Number.isSafeInteger(line) || line < 1 || line > lines) continue;
    const previous = marks.get(line);
    marks.set(line, { severity: previous?.severity === 'error' || severity === 'error' ? 'error' : 'warning', count: (previous?.count ?? 0) + 1 });
  }
  return marks;
}

// Keep optional main-thread decoration bounded, even for documents the Worker cannot check.
// Editing, all position/navigation commands, and the Problems list remain usable above the cap.
const MAX_SOURCE = 200_000;
const MAX_LINES = 20_000;
const MAX_VISIBLE_LINES = 500;
const layoutProperties = ['fontFamily', 'fontSize', 'fontStyle', 'fontWeight', 'fontVariant',
  'lineHeight', 'letterSpacing', 'wordSpacing', 'textIndent', 'textAlign', 'direction', 'tabSize',
  'whiteSpace', 'overflowWrap', 'wordBreak', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'] as const;

export type SourceGutter = {
  clear: () => void;
  messages: (text: string, messages: readonly RenderMessage[]) => void;
};

/** The browser's textarea is still the only editable surface. The mirror contains only an
 * inert text node, measures native soft wrapping, and the overlay draws only visible logical
 * rows. No DOM input substitution or changes to text, selection, scroll, history or document storage. */
export function setupSourceGutter(field: HTMLTextAreaElement, key: string): SourceGutter {
  const shell = document.querySelector<HTMLElement>('.editor-shell')!;
  const layer = document.querySelector<HTMLElement>('#source-decoration')!;
  const label = document.querySelector<HTMLElement>('#line-numbers-label')!;
  const option = document.querySelector<HTMLInputElement>('#line-numbers')!;
  const note = document.querySelector<HTMLElement>('#source-gutter-note')!;
  let text: string | undefined;
  let starts: number[] = [];
  let checkedText: string | undefined;
  let diagnostics: readonly RenderMessage[] = [];
  let mirror: HTMLDivElement | undefined;
  let mirrorText: Text | undefined;
  let signature = '';
  let dirty = true;
  let frame: number | undefined;
  try { option.checked = sessionStorage.getItem(key) === 'on'; } catch { /* View preference only. */ }

  function discardMirror(): void {
    mirror?.remove();
    mirror = undefined;
    mirrorText = undefined;
    signature = '';
  }
  function clearRows(): void {
    layer.replaceChildren();
    layer.hidden = true;
  }
  function schedule(): void {
    if (frame === undefined) frame = requestAnimationFrame(() => { frame = undefined; paint(); });
  }
  function invalidate(): void {
    dirty = true;
    clearRows();
    label.hidden = shell.hidden;
    if (shell.hidden) {
      note.hidden = true;
      discardMirror();
    }
    schedule();
  }
  function paint(): void {
    if (shell.hidden || !field.isConnected || !field.clientWidth || !field.clientHeight) {
      clearRows();
      discardMirror();
      return;
    }
    const current = field.value; // HTMLTextAreaElement normalizes CRLF/lone CR to LF.
    const requested = option.checked || (checkedText === current && diagnostics.length > 0);
    if (!requested) {
      shell.removeAttribute('data-line-numbers');
      note.hidden = true;
      clearRows();
      discardMirror();
      text = undefined;
      starts = [];
      return;
    }
    if (current !== text) {
      text = current;
      starts = current.length <= MAX_SOURCE ? lineStarts(current) : [];
      dirty = true;
    }
    const supported = starts.length > 0 && starts.length <= MAX_LINES;
    shell.toggleAttribute('data-line-numbers', option.checked && supported);
    note.hidden = !requested || supported;
    const marks = checkedText === current && supported ? sourceLineMarks(starts.length, diagnostics) : new Map<number, Mark>();
    if (!supported || (!option.checked && !marks.size)) {
      clearRows();
      discardMirror();
      return;
    }
    const style = getComputedStyle(field);
    const width = field.clientWidth;
    const height = field.clientHeight;
    const lineHeight = Number.parseFloat(style.lineHeight);
    if (!(lineHeight > 0)) {
      clearRows();
      return;
    }
    const layoutKey = [width, ...layoutProperties.map(p => style[p])].join('|');
    if (!mirror) {
      mirror = document.createElement('div');
      mirror.setAttribute('aria-hidden', 'true');
      Object.assign(mirror.style, { position: 'fixed', top: '0', left: '0', visibility: 'hidden',
        pointerEvents: 'none', userSelect: 'none', boxSizing: 'border-box', border: '0', margin: '0', overflow: 'visible' });
      document.body.append(mirror);
      dirty = true;
    }
    if (dirty || signature !== layoutKey) {
      for (const p of layoutProperties) mirror.style[p] = style[p];
      mirror.style.width = width + 'px';
      // Trailing empty lines need a measurable zero-width glyph.
      mirrorText = document.createTextNode(current + (!current || current.endsWith('\n') ? '\u200b' : ''));
      mirror.replaceChildren(mirrorText);
      signature = layoutKey;
      dirty = false;
    }
    const origin = mirror.getBoundingClientRect().top;
    const paddingTop = Number.parseFloat(style.paddingTop);
    const paddingBottom = Number.parseFloat(style.paddingBottom);
    const range = document.createRange();
    function topOf(i: number): number {
      if (i === starts.length) return mirror!.getBoundingClientRect().bottom - origin - paddingBottom;
      if (i === 0) return paddingTop;
      const at = starts[i]!;
      range.setStart(mirrorText!, at);
      // A collapsed range at a newline boundary may belong to the preceding visual row.
      // Measure a complete first code point, including empty-line newlines and the sentinel.
      const size = (mirrorText!.data.codePointAt(at) ?? 0) > 0xffff ? 2 : 1;
      range.setEnd(mirrorText!, Math.min(at + size, mirrorText!.length));
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
      return rect.top - origin + (rect.height - lineHeight) / 2;
    }
    const scroll = Math.max(0, field.scrollTop);
    const bottom = scroll + height;
    let lo = 0, hi = starts.length;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (topOf(mid) <= scroll) lo = mid;
      else hi = mid;
    }

    // The absolute sibling follows a resizable or flexed textarea; never wrap/reparent it,
    // change the resize handle's geometry, or capture a pointer inside the native field.
    const box = field.getBoundingClientRect();
    const shellBox = shell.getBoundingClientRect();
    layer.style.left = box.left - shellBox.left - shell.clientLeft + field.clientLeft + 'px';
    layer.style.top = box.top - shellBox.top - shell.clientTop + field.clientTop + 'px';
    layer.style.width = width + 'px';
    layer.style.height = height + 'px';
    layer.style.font = style.font;
    const rows = document.createDocumentFragment();
    for (let i = lo, count = 0; i < starts.length && count < MAX_VISIBLE_LINES; i++, count++) {
      const top = topOf(i);
      if (top >= bottom) break;
      const next = topOf(i + 1);
      if (next <= scroll) continue;
      const mark = marks.get(i + 1);
      if (!option.checked && !mark) continue;
      const row = document.createElement('div');
      row.className = 'source-line';
      row.dataset.line = String(i + 1);
      row.style.top = top - scroll + 'px';
      row.style.height = Math.max(lineHeight, next - top) + 'px';
      if (mark) {
        row.dataset.severity = mark.severity;
        row.dataset.count = String(mark.count);
      }
      if (option.checked) {
        const number = document.createElement('span');
        number.className = 'source-line-number';
        number.textContent = String(i + 1);
        row.append(number);
      }
      rows.append(row);
    }
    layer.replaceChildren(rows);
    layer.hidden = !layer.childElementCount;
  }

  field.addEventListener('scroll', () => { clearRows(); schedule(); }, { passive: true });
  option.addEventListener('change', () => {
    try { sessionStorage.setItem(key, option.checked ? 'on' : 'off'); } catch { /* View preference only. */ }
    invalidate();
  });
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(invalidate);
    observer.observe(field);
    observer.observe(shell);
  }
  // The appearance style can change the native border/font without changing its outer box.
  new MutationObserver(invalidate).observe(document.documentElement, { attributes: true, attributeFilter: ['data-active-style', 'data-color-scheme', 'style'] });
  window.addEventListener('resize', invalidate);
  document.fonts?.addEventListener('loadingdone', invalidate);
  invalidate();
  return {
    clear() {
      checkedText = undefined;
      diagnostics = [];
      invalidate();
    },
    messages(value, messages) {
      if (shell.hidden || value !== field.value) return;
      checkedText = value;
      diagnostics = messages;
      invalidate();
    },
  };
}
