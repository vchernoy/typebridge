/** Label and naming helpers for the Documents list (pure; no DOM). */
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

/** First ATX heading of Markdown text, outside fenced code; '' when there is none. */
export function firstMarkdownHeading(text: string): string {
  let fence = '';
  for (const line of text.split(/\r\n|\r|\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = '';
      continue;
    }
    if (fence) continue;
    const heading = /^ {0,3}#{1,6}(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
    if (!heading) continue;
    const body = (heading[1] ?? '').replace(/(?:^|[ \t]+)#+$/, '').trim();
    if (body) return body;
  }
  return '';
}

/**
 * First line of Markdown text that reads as text, like a word processor naming an untitled
 * document. Skips front matter, fenced code, HTML comments, `<tag>` lines, ActiveMD `::`
 * directives and lines of only `=`, `-`, `*` or `_` (setext underlines and rules), and drops
 * leading `>` and list markers. A setext heading (`Title` over `===`) gives its own text. '' when none.
 */
export function firstMarkdownTextLine(text: string): string {
  const lines = text.split(/\r\n|\r|\n/);
  let i = 0;
  if (/^---\s*$/.test(lines[0] ?? '')) {
    const end = lines.findIndex((line, n) => n > 0 && /^(---|\.\.\.)\s*$/.test(line));
    if (end > 0) i = end + 1;
  }
  let fence = '';
  let comment = false;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    // Inside a comment, backticks are comment text; inside a code fence, `<!--` is code.
    if (!fence && (comment || /^\s*<!--/.test(line))) {
      comment = !line.includes('-->');
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = '';
      continue;
    }
    if (fence) continue;
    if (/^\s*(<\/?[A-Za-z][^>]*>\s*)+$/.test(line) || /^\s*::/.test(line)) continue;
    if (/^\s*([=\-*_]\s*)+$/.test(line)) continue;
    const body = line.replace(/^\s*(>\s*)*([-*+]\s+|\d{1,9}[.)]\s+)?(\[[ xX]\]\s+)?/, '').trim();
    if (body) return body;
  }
  return '';
}

/**
 * Name shown in the Documents list (#459). A document still carrying a placeholder
 * name is shown under its first Markdown heading, or else its first line of text (Markdown),
 * or its first non-empty line (plain text), capped to a short length. Display only: the stored
 * title is unchanged.
 */
export function draftListName(params: { title: string; text: string; format?: string }): string {
  const title = params.title.trim() || UNTITLED_TITLE;
  if (!isPlaceholderTitle(title)) return title;
  const derived = params.format === 'markdown'
    ? firstMarkdownHeading(params.text) || firstMarkdownTextLine(params.text)
    : params.text.split(/\r\n|\r|\n/).find(line => line.trim()) ?? '';
  return capName(derived) || title;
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
