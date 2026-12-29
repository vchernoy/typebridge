/**
 * Documents list (#459): an accessible single-select listbox replacing the native
 * `<select size>`. Rows are `role="option"` elements with `data-value` (the document id),
 * two visual lines (title with badges; preview and edited time) and an accessible name
 * that carries all of it. The listbox keeps DOM focus and points at the active row
 * with aria-activedescendant: ↑/↓/Home/End move the highlight without opening,
 * Enter/Space or a click opens. Typing letters highlights the next row whose name starts
 * with them. Opening dispatches `change` on the listbox element.
 */
import { draftRowAccessibleName, typeaheadIndex } from '../editor/draft-list';

export type DocumentListRow = {
  id: string;
  /** Name shown on line 1 (the title, or an auto-name for placeholder titles). */
  name: string;
  preview: string;
  /** Short edited time ("5 min ago"); empty when unknown. */
  edited: string;
  /** Full edited date and time for the tooltip; optional. */
  editedTitle?: string;
  current: boolean;
  badges: readonly string[];
};

export type PickSource = 'pointer' | 'keyboard';

/** Typeahead forgets the letters after this pause, as native lists do. */
const TYPEAHEAD_RESET_MS = 1000;

let nextListId = 0;

export class DocumentList {
  readonly element: HTMLElement;
  private rows: HTMLElement[] = [];
  private names: string[] = [];
  private selected = '';
  private active = '';
  private isDisabled = false;
  private readonly prefix: string;
  private lastPick: PickSource = 'pointer';
  private typed = '';
  private typedAt = 0;

  constructor(element: HTMLElement) {
    this.element = element;
    this.prefix = `${element.id || 'document-list'}-option-${nextListId++}`;
    element.setAttribute('role', 'listbox');
    element.tabIndex = 0;
    element.addEventListener('keydown', event => { this.onKeydown(event); });
    element.addEventListener('click', event => {
      const row = (event.target as Element | null)?.closest<HTMLElement>('[role="option"]');
      if (!row || !element.contains(row) || this.isDisabled) return;
      this.setActive(row.dataset.value ?? '', false);
      this.pick('pointer');
    });
    // A disabled list takes no focus from a press either.
    element.addEventListener('mousedown', event => { if (this.isDisabled) event.preventDefault(); });
    element.addEventListener('focus', () => {
      if (!this.active || !this.rowFor(this.active)) this.setActive(this.selectedOrFirst(), false);
      else this.scrollActiveIntoView();
    });
    element.addEventListener('blur', () => { this.typed = ''; });
  }

  /** The selected (current) document id; '' when none. */
  get value(): string { return this.selected; }
  set value(id: string) {
    // A re-render (e.g. after an autosave) re-assigns the same id: keep the keyboard highlight then,
    // so Enter still opens the row the person moved to. Only a new current document moves it.
    const changed = id !== this.selected;
    this.selected = id;
    for (const row of this.rows) row.setAttribute('aria-selected', String(row.dataset.value === id && id !== ''));
    if (changed && id && this.rowFor(id)) this.setActive(id, false);
  }

  /** Move the highlight to the current document (or the first row), e.g. when the menu opens. */
  highlightSelected(): void {
    const target = this.selectedOrFirst();
    if (target) this.setActive(target, false);
  }

  get disabled(): boolean { return this.isDisabled; }
  set disabled(disabled: boolean) {
    this.isDisabled = disabled;
    if (disabled) this.element.setAttribute('aria-disabled', 'true');
    else this.element.removeAttribute('aria-disabled');
    this.element.tabIndex = disabled ? -1 : 0;
  }

  /** How the last pick was made, for listeners of `change`. */
  get pickSource(): PickSource { return this.lastPick; }

  /** The highlighted row's id; '' when the list is empty. */
  get activeId(): string { return this.active; }

  /** Calls `listener` with the picked id each time a row is opened. */
  onChange(listener: (id: string) => void): void {
    this.element.addEventListener('change', () => { listener(this.selected); });
  }

  setRows(rows: readonly DocumentListRow[]): void {
    const keepActive = this.active;
    const previous = new Map(this.rows.map(row => [row.dataset.value, row]));
    this.rows = rows.map((row, index) => this.renderRow(row, index, previous.get(row.id)));
    this.names = rows.map(row => row.name);
    // Keep unchanged pointer targets connected across background autosave refreshes.
    const retained = new Set<Node>(this.rows);
    for (const child of [...this.element.childNodes]) if (!retained.has(child)) child.remove();
    let cursor = this.element.firstChild;
    for (const row of this.rows) {
      if (row === cursor) cursor = cursor.nextSibling;
      else this.element.insertBefore(row, cursor);
    }
    this.active = '';
    this.element.removeAttribute('aria-activedescendant');
    for (const row of this.rows) row.setAttribute('aria-selected', String(row.dataset.value === this.selected && this.selected !== ''));
    const target = keepActive && this.rowFor(keepActive) ? keepActive : this.selectedOrFirst();
    if (target) this.setActive(target, false);
  }

  /** Highlight the first row (used when a search query narrows the list). */
  activateFirst(): void {
    const first = this.rows[0]?.dataset.value;
    if (first) this.setActive(first, false);
  }

  focus(): void { this.element.focus(); }

  private renderRow(data: DocumentListRow, index: number, row: HTMLElement = document.createElement('div')): HTMLElement {
    row.id = `${this.prefix}-${index}`;
    row.className = 'doc-row';
    row.setAttribute('role', 'option');
    row.dataset.value = data.id;
    if (data.current) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
    row.setAttribute('aria-label', draftRowAccessibleName(data));

    const head = document.createElement('span');
    head.className = 'doc-row-head';
    head.setAttribute('aria-hidden', 'true');
    const title = document.createElement('span');
    title.className = 'doc-row-title';
    title.textContent = data.name;
    head.append(title);
    for (const label of data.badges) {
      const badge = document.createElement('span');
      badge.className = 'doc-row-badge';
      badge.textContent = label;
      head.append(badge);
    }

    const meta = document.createElement('span');
    meta.className = 'doc-row-meta';
    meta.setAttribute('aria-hidden', 'true');
    const preview = document.createElement('span');
    preview.className = 'doc-row-preview';
    preview.textContent = data.preview;
    const time = document.createElement('span');
    time.className = 'doc-row-time';
    time.textContent = data.edited;
    if (data.editedTitle) time.title = data.editedTitle;
    meta.append(preview, time);

    const children = [head, meta];
    if (row.childNodes.length !== children.length
      || children.some((child, index) => !child.isEqualNode(row.childNodes[index] ?? null))) {
      row.replaceChildren(...children);
    }
    return row;
  }

  private rowFor(id: string): HTMLElement | undefined {
    return this.rows.find(row => row.dataset.value === id);
  }

  private selectedOrFirst(): string {
    if (this.selected && this.rowFor(this.selected)) return this.selected;
    return this.rows[0]?.dataset.value ?? '';
  }

  private setActive(id: string, scroll = true): void {
    const row = this.rowFor(id);
    for (const other of this.rows) {
      if (other !== row) delete other.dataset.active;
    }
    if (!row) {
      this.active = '';
      this.element.removeAttribute('aria-activedescendant');
      return;
    }
    this.active = id;
    row.dataset.active = 'true';
    this.element.setAttribute('aria-activedescendant', row.id);
    if (scroll) this.scrollActiveIntoView();
  }

  private scrollActiveIntoView(): void {
    const row = this.active ? this.rowFor(this.active) : undefined;
    if (!row || this.element.offsetParent === null) return;
    // Scroll only the list, never the page or the panel around it.
    // Measure in the list's own scroll coordinates: offsetTop would be relative to the panel.
    const list = this.element.getBoundingClientRect();
    const top = row.getBoundingClientRect().top - list.top - this.element.clientTop + this.element.scrollTop;
    const bottom = top + row.offsetHeight;
    // Keep the list's padding in view too, so the first and last rows scroll fully to the edges.
    const style = getComputedStyle(this.element);
    const padTop = parseFloat(style.paddingTop) || 0;
    const padBottom = parseFloat(style.paddingBottom) || 0;
    if (top - padTop < this.element.scrollTop) this.element.scrollTop = Math.max(0, top - padTop);
    else if (bottom + padBottom > this.element.scrollTop + this.element.clientHeight) {
      this.element.scrollTop = bottom + padBottom - this.element.clientHeight;
    }
  }

  private onKeydown(event: KeyboardEvent): void {
    if (this.isDisabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const index = this.rows.findIndex(row => row.dataset.value === this.active);
    if (this.typeahead(event, index)) return;
    const move = (to: number): void => {
      event.preventDefault();
      this.typed = '';
      const row = this.rows[Math.max(0, Math.min(this.rows.length - 1, to))];
      if (row) this.setActive(row.dataset.value ?? '');
    };
    switch (event.key) {
      case 'ArrowDown': move(index < 0 ? 0 : index + 1); break;
      case 'ArrowUp': move(index < 0 ? 0 : index - 1); break;
      case 'Home': move(0); break;
      case 'End': move(this.rows.length - 1); break;
      case 'PageDown': move((index < 0 ? 0 : index) + 5); break;
      case 'PageUp': move((index < 0 ? 0 : index) - 5); break;
      case 'Enter':
      case ' ':
        if (event.repeat) { event.preventDefault(); return; }
        if (!this.active) return;
        event.preventDefault();
        this.pick('keyboard');
        break;
    }
  }

  /** Letters jump to a row by its shown name; Space is a letter only while a name is being typed. */
  private typeahead(event: KeyboardEvent, index: number): boolean {
    // Named keys (Enter, ArrowDown, Shift) are longer than one character.
    if (event.isComposing || [...event.key].length !== 1) return false;
    if (event.timeStamp - this.typedAt > TYPEAHEAD_RESET_MS) this.typed = '';
    if (event.key === ' ' && !this.typed) return false;
    event.preventDefault();
    this.typed += event.key;
    this.typedAt = event.timeStamp;
    const id = this.rows[typeaheadIndex(this.names, this.typed, index)]?.dataset.value;
    if (id) this.setActive(id);
    return true;
  }

  private pick(source: PickSource): void {
    if (!this.active) return;
    this.typed = '';
    this.lastPick = source;
    this.value = this.active;
    this.element.dispatchEvent(new Event('change', { bubbles: true }));
  }
}
