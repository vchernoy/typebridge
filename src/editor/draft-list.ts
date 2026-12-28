/** Label and naming helpers for the Documents list (pure; no DOM). */
import { UNTITLED_TITLE } from './drafts';

/** Preview reads at most this much Markdown source, so a multi-megabyte document costs no more. */
const PREVIEW_SOURCE_MAX = 20_000;

/** A longer line is read by its two ends: patterns that repeat a group overflow the stack at millions of repeats. */
const LINE_MAX = 100_000;

function boundedLine(line: string): string {
  return line.length <= LINE_MAX ? line : line.slice(0, LINE_MAX / 2) + line.slice(-LINE_MAX / 2);
}

/** Whitespace-separated words of `text` joined by one space; stops soon after `max` characters. */
function flatText(text: string, max: number): string {
  let flat = '';
  for (const [word] of text.matchAll(/\S+/g)) {
    flat += flat ? ` ${word}` : word;
    if (flat.length > max) break;
  }
  return flat;
}

/**
 * Short single-line preview of document body for the list (#175 step 8). Markdown is shown as
 * the text a reader sees, without its markers (#459); a document with nothing but code shows it.
 */
export function draftTextPreview(text: string, max = 48, format?: string): string {
  const flat = (format === 'markdown' && markdownPreviewText(text, max)) || flatText(text, max);
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function markdownPreviewText(text: string, max: number): string {
  const start = text.slice(0, PREVIEW_SOURCE_MAX);
  let source = '';
  for (const line of markdownTextLines(start)) {
    const body = withoutHeadingMarkers(line);
    if (body) source += source ? ` ${body}` : body;
    // Markers take room too: read well past what is shown.
    if (source.length > max * 8) break;
  }
  return withoutInlineMarkdown(source, definedLabels(start));
}

/** One line without heading markers and a hard break's backslash. */
function withoutHeadingMarkers(line: string): string {
  const body = line.replace(/\s+/g, ' ').replace(/\\$/, '');
  return /^#{1,6}( |$)/.test(body) ? body.replace(/^#+ ?/, '').replace(/(?:^| )#+$/, '') : body;
}

/** `[label]: address "title"` (a link's address) and `[^label]: text` (a footnote), each on its own line. */
const DEFINITION = /^ {0,3}\[((?!\^)(?:[^[\]\\]|\\.)+)\]:\s*(?:<[^<>]*>|[^\s<]\S*)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*$|^ {0,3}\[(\^[^[\]\s]+)\]:/;

function labelKey(label: string): string {
  return label.replace(/[`\\]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Labels the text defines: only `[words][label]`, `[label]` and `[^label]` with one of them are links. */
function definedLabels(text: string): ReadonlySet<string> {
  const labels = new Set<string>();
  if (!text.includes(']:')) return labels;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const found = DEFINITION.exec(line);
    if (found) labels.add(labelKey(found[1] ?? found[2]!));
  }
  return labels;
}

/** Emphasis markers in the order they are removed; `_` inside a word (snake_case) stays. */
const EMPHASIS: readonly (readonly [RegExp, string])[] = [
  [/\*\*\*(?=[^\s*])(.*?[^\s*])\*\*\*/g, '$1'],
  [/\*\*(?=[^\s*])(.*?[^\s*])\*\*/g, '$1'],
  [/\*(?=[^\s*])(.*?[^\s*])\*/g, '$1'],
  [/(^|[^\p{L}\p{N}_])(_{1,3})(?=[^\s_])(.*?[^\s_])\2(?![\p{L}\p{N}_])/gu, '$1$3'],
  [/~~(?=[^\s~])(.*?[^\s~])~~/g, '$1'],
];

/**
 * Markdown text without its inline markers, links as their text: enough for a preview, not a parser.
 * `labels` are the reference and footnote labels the document defines.
 */
function withoutInlineMarkdown(source: string, labels: ReadonlySet<string>): string {
  // Escaped characters, code spans and `<address>` links are literal: hold them in private-use characters meanwhile.
  const literals: string[] = [];
  const held = (text: string): string => text.replace(/[\uE000-\uF8FF]/g, mark => literals[mark.charCodeAt(0) - 0xE000] ?? mark);
  let text = source.replace(/\\([!-/:-@[-`{-~])|(`+)([^`]|[^`].*?[^`])\2(?!`)|<([a-z][a-z0-9+.-]{1,31}:[^<>\s]*|[^<>\s@:\\`]+@[a-z0-9.-]+)>|[\uE000-\uF8FF]/gi, (match, escaped?: string, _ticks?: string, code?: string, address?: string) => {
    if (literals.length > 0xF8FF - 0xE000) return match;
    literals.push(escaped ?? code?.trim() ?? address ?? match);
    return String.fromCharCode(0xE000 + literals.length - 1);
  });
  text = text
    .replace(/<!--.*?-->/g, '')
    .replace(/<\/?[a-z][^<>]*>/gi, '')
    // An ActiveMD control or `{{value}}` shows a number in Preview, not the name written here.
    .replace(/(^|[^:\w]):[a-z][a-z-]*(?:\[(?:[^[\]]|\[[^[\]]*\])*\](?:\{[^{}]*\})?|\{[^{}]*\})/gi, '$1…')
    .replace(/\{\{[^{}]*\}\}/g, '…')
    .replace(/…(?: …)+/g, '…')
    // Images first, so a linked image gives its alternative text. A long address may be cut off.
    .replace(/!\[([^[\]]*)\]\((?:[^()]*(?:\([^()]*\)[^()]*)*\)|[^\s()]*$)/g, '$1')
    .replace(/\[([^[\]]*)\]\((?:[^()]*(?:\([^()]*\)[^()]*)*\)|[^\s()]*$)/g, '$1');
  if (labels.size > 0) {
    const isLabel = (label: string): boolean => labels.has(labelKey(held(label)));
    text = text
      .replace(/\[(\^[^[\]\s]+)\]/g, (match, label: string) => isLabel(label) ? '' : match)
      .replace(/!?\[([^[\]]+)\](?:\[([^[\]]*)\])?/g, (match, words: string, label?: string) => isLabel(label || words) ? words : match);
  }
  text = text
    // The preview shows only the start; long text would make unpaired emphasis slow to rule out.
    .slice(0, 1000);
  for (const [marker, content] of EMPHASIS) text = text.replace(marker, content);
  return held(text).replace(/\s+/g, ' ').trim();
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
  for (const whole of text.split(/\r\n|\r|\n/)) {
    const line = whole.slice(0, PREVIEW_SOURCE_MAX);
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = '';
      continue;
    }
    if (fence) continue;
    // By hand, not with one pattern, which would try every split of a long run of spaces (#629).
    const start = /^ {0,3}#{1,6}(?=[ \t]|$)/.exec(line)?.[0].length;
    if (start === undefined) continue;
    let body = line.slice(start).trim();
    let end = body.length;
    while (body[end - 1] === '#') end--;
    if (end === 0 || /[ \t]/.test(body[end - 1]!)) body = body.slice(0, end).trimEnd();
    if (body) return body;
  }
  return '';
}

function withoutQuoteMarkers(line: string): string {
  return line.replace(/^\s*(>\s*)*/, '').trim();
}

/** A table's rule line, such as `---|:-:`, without its `>` marker. */
const TABLE_RULE = /^(?=.*\|)\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;

/**
 * Lines of Markdown text that read as text. Skips front matter, fenced code, `$$` math blocks,
 * HTML comments, `<tag>` lines, ActiveMD `::` directives, link and footnote definitions and lines
 * of only `=`, `-`, `*` or `_` (setext underlines and rules), and drops leading `>` and list
 * markers and the borders of table cells.
 */
function* markdownTextLines(text: string): Generator<string> {
  const whole = text.split(/\r\n|\r|\n/); // Closing marks are looked for in all of a long line (#629).
  const lines = whole.map(boundedLine);
  let i = 0;
  if (/^---\s*$/.test(lines[0] ?? '')) {
    const end = lines.findIndex((line, n) => n > 0 && /^(---|\.\.\.)\s*$/.test(line));
    if (end > 0) i = end + 1;
  }
  let fence = '';
  let comment = false;
  let math = false;
  let table = false;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    // Inside a comment, backticks are comment text; inside a code fence, `<!--` is code.
    if (!fence && (comment || /^\s*<!--/.test(line))) {
      comment = !whole[i]!.includes('-->');
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = '';
      continue;
    }
    if (fence) continue;
    if (math) {
      math = !/\$\$\s*$/.test(line);
      continue;
    }
    // `$$` alone or before TeX opens a block; `$$ x $$` is all of one; `$$x$$ text` is a line of text.
    const opening = /^\s*\$\$/.test(line) && !whole[i]!.includes('$$', whole[i]!.indexOf('$$') + 2);
    if (opening || /^\s*\$\$.*\$\$\s*$/.test(line)) {
      math = opening;
      continue;
    }
    // A real tag name ends at whitespace, "/" or ">"; an autolink's ":" or "@" is not a tag boundary.
    if (/^\s*(<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^>]*)?\/?>\s*)+$/.test(line) || /^\s*::/.test(line)) continue;
    if (/^\s*([=\-*_]\s*)+$/.test(line) || DEFINITION.test(line)) continue;
    const body = line.replace(/^\s*(>\s*)*([-*+]\s+|\d{1,9}[.)]\s+)?(\[[ xX]\]\s+)?/, '').trim();
    // A table runs from the line above its rule line to a blank line. `\|` in a cell is a character.
    table = !!body && (table || (body.includes('|') && TABLE_RULE.test(withoutQuoteMarkers(lines[i + 1] ?? ''))));
    if (table && TABLE_RULE.test(body)) continue;
    const text = table ? body.replace(/\\\||\|/g, mark => mark === '|' ? ' ' : '|').trim() : body;
    if (text) yield text;
  }
}

/**
 * The first Markdown heading, or else the first line of text, without its markers (#597), like a
 * word processor naming an untitled document. Skips one that has no words then, such as a logo
 * without a description. '' when none.
 */
function markdownName(text: string): string {
  const labels = definedLabels(text.slice(0, PREVIEW_SOURCE_MAX));
  const clean = (line: string): string => {
    const name = withoutInlineMarkdown(withoutHeadingMarkers(line.slice(0, PREVIEW_SOURCE_MAX)), labels);
    // Only live values ("…") say nothing about the document.
    return /[^…\s]/.test(name) ? name : '';
  };
  const heading = clean(firstMarkdownHeading(text));
  if (heading) return heading;
  // Lines without words are skipped, but only so far, so a crafted long text stays quick to list.
  let left = PREVIEW_SOURCE_MAX;
  for (const line of markdownTextLines(text)) {
    const name = clean(line);
    if (name) return name;
    left -= line.length;
    if (left <= 0) break;
  }
  return '';
}

/**
 * Name shown in the Documents list (#459). A document still carrying a placeholder
 * name is shown under its first Markdown heading, or else its first line of text (Markdown,
 * both without markers), or its first non-empty line (plain text), capped to a short length.
 * Display only: the stored title is unchanged.
 */
export function draftListName(params: { title: string; text: string; format?: string }): string {
  const title = params.title.trim() || UNTITLED_TITLE;
  if (!isPlaceholderTitle(title)) return title;
  const derived = params.format === 'markdown'
    ? markdownName(params.text)
    : params.text.split(/\r\n|\r|\n/).find(line => line.trim()) ?? '';
  return capName(derived) || title;
}

/** Small badges for a list row, in display order (#459). */
export function draftBadges(params: {
  unsaved: boolean;
  openElsewhere: boolean;
  privateNotSaved: boolean;
  localLiveMirror?: boolean;
}): string[] {
  const badges: string[] = [];
  if (params.privateNotSaved) badges.push('Private · Not saved');
  else if (params.unsaved) badges.push('Unsaved');
  if (params.openElsewhere) badges.push('Open in another window');
  if (params.localLiveMirror) badges.push('Local Live Share mirror');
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

/** Comparable form of a name or typed text for typeahead: case and Unicode form do not matter. */
function typeaheadKey(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trimStart();
}

/**
 * Typeahead in the Documents listbox (#459, WAI-ARIA listbox pattern): index of the row whose
 * shown name starts with what was typed, searching on from `active` and wrapping; -1 when none.
 * The first letter moves past the active row, more letters may keep it, and one letter typed
 * again and again steps through the names that start with it.
 */
export function typeaheadIndex(names: readonly string[], typed: string, active: number): number {
  const query = typeaheadKey(typed);
  if (!query) return -1;
  const keys = names.map(typeaheadKey);
  const find = (prefix: string, start: number): number => {
    for (let step = 0; step < keys.length; step++) {
      const index = (start + step) % keys.length;
      if (keys[index]!.startsWith(prefix)) return index;
    }
    return -1;
  };
  const letters = [...query];
  if (letters.length === 1) return find(query, active + 1);
  const found = find(query, Math.max(0, active));
  return found < 0 && letters.every(letter => letter === letters[0]) ? find(letters[0]!, active + 1) : found;
}
