/** Label and naming helpers for the Documents list (pure; no DOM). */
import { fromMarkdown } from 'mdast-util-from-markdown';
import { UNTITLED_TITLE } from './drafts';

/** Short single-line preview of document body for the list (#175 step 8). */
export function draftTextPreview(text: string, max = 48): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/**
 * One compact edited-time style (#459): "Just now", "5 min ago", "14 h ago",
 * "1 day ago" / "3 days ago", then a short date ("Nov 9"), with the year only
 * when it is not the current year. Empty when the time is unknown.
 */
export function draftEditedLabel(updatedAt: number, now = Date.now(), locale?: string): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return '';
  const delta = Math.max(0, now - updatedAt);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (delta < minute) return 'Just now';
  if (delta < hour) return `${Math.floor(delta / minute)} min ago`;
  if (delta < day) return `${Math.floor(delta / hour)} h ago`;
  if (delta < 7 * day) {
    const n = Math.floor(delta / day);
    return n === 1 ? '1 day ago' : `${n} days ago`;
  }
  try {
    const date = new Date(updatedAt);
    const sameYear = date.getFullYear() === new Date(now).getFullYear();
    return date.toLocaleDateString(locale, sameYear
      ? { month: 'short', day: 'numeric' }
      : { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

const PLACEHOLDER = new RegExp(`^${UNTITLED_TITLE}(?: [1-9]\\d*)?$`);

/** True for the default names New gives (`Untitled document`, `Untitled document N`). */
export function isPlaceholderTitle(title: string): boolean {
  return PLACEHOLDER.test(title.trim());
}

const NAME_MAX = 60;

function capName(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= NAME_MAX ? flat : `${flat.slice(0, NAME_MAX - 1).trimEnd()}…`;
}

/** First top-level Markdown heading; code, HTML, references and containers are not headings. */
export function firstMarkdownHeading(text: string): string {
  for (const node of fromMarkdown(text).children) {
    if (node.type !== 'heading') continue;
    // Inline-node spans omit ATX/setext markers and reference definitions. Keep authored
    // inline Markdown, matching existing display names, rather than rendering HTML here.
    const start = node.children[0]?.position?.start.offset;
    const end = node.children.at(-1)?.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    const body = text.slice(start, end).replace(/\s+/g, ' ').trim();
    if (body) return body;
  }
  return '';
}

/**
 * Name shown in the Documents list (#459). A document still carrying a placeholder
 * name is shown under its first Markdown heading (Markdown) or first non-empty line
 * (plain text), capped to a short length. Display only: the stored title is unchanged.
 */
export function draftListName(params: { title: string; text: string; format?: string }): string {
  const title = params.title.trim() || UNTITLED_TITLE;
  if (!isPlaceholderTitle(title)) return title;
  const derived = params.format === 'markdown'
    ? firstMarkdownHeading(params.text)
    : params.text.split(/\r\n|\r|\n/).find(line => line.trim()) ?? '';
  return capName(derived) || title;
}

type NameSource = { id: string; title: string; text: string; format?: string };

/** Page-local, current-document-only cache. Nothing is persisted or shared across windows. */
export function createDraftListNameCache(derive: typeof draftListName = draftListName) {
  const entries = new Map<string, NameSource & { name: string }>();
  return {
    get(source: NameSource): string {
      const old = entries.get(source.id);
      if (old && old.title === source.title && old.text === source.text && old.format === source.format) return old.name;
      const name = derive(source);
      entries.set(source.id, { ...source, name });
      return name;
    },
    retain(ids: ReadonlySet<string>): void {
      for (const id of entries.keys()) if (!ids.has(id)) entries.delete(id);
    },
    clear(): void { entries.clear(); },
  };
}

/** Small badges for a list row, in display order (#459). */
export function draftBadges(params: {
  unsaved: boolean;
  openElsewhere: boolean;
  privateNotSaved: boolean;
}): string[] {
  const badges: string[] = [];
  if (params.privateNotSaved) badges.push('Private · Not saved');
  else if (params.unsaved) badges.push('Unsaved');
  if (params.openElsewhere) badges.push('Open in another window');
  return badges;
}

/** Accessible name of a list row: everything the two visual lines show. */
export function draftRowAccessibleName(params: {
  name: string;
  badges: readonly string[];
  preview: string;
  edited: string;
}): string {
  return [params.name, ...params.badges, params.preview, params.edited ? `edited ${params.edited === 'Just now' ? 'just now' : params.edited}` : '']
    .filter(Boolean).join(', ');
}

/** Case-insensitive match against the stored title, the shown name and the body. */
export function draftMatchesQuery(params: {
  title: string;
  /** Name shown in the list when it differs from the title (auto-named documents). */
  name?: string;
  text: string;
  query: string;
}): boolean {
  const q = params.query.trim().toLowerCase();
  if (!q) return true;
  return params.title.toLowerCase().includes(q)
    || (params.name ?? '').toLowerCase().includes(q)
    || params.text.toLowerCase().includes(q);
}
