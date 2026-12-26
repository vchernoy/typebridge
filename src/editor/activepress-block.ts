/**
 * The block that Export… → Copy for ActivePress puts on the clipboard (#508): the whole Markdown
 * document in one `active-md` fence, which course-platform turns into one interactive document.
 */

/** course-platform's limit for the Markdown of one document, in UTF-8 bytes, without the fence. */
export const ACTIVEPRESS_MAX_BYTES = 128 * 1024;

export type ActivePressBlock =
  | { ok: true; block: string; bytes: number }
  | { ok: false; reason: 'too-large'; bytes: number }
  | { ok: false; reason: 'character'; line: number };

/** NUL, or half of a surrogate pair: neither survives the clipboard and UTF-8 unchanged. */
const BROKEN_CHARACTER = /[\0\p{Surrogate}]/u;

/** Line endings become LF; everything else is copied as it is. */
export function activePressBlock(text: string): ActivePressBlock {
  const source = text.replace(/\r\n?/g, '\n');
  const broken = BROKEN_CHARACTER.exec(source);
  if (broken) return { ok: false, reason: 'character', line: source.slice(0, broken.index).split('\n').length };
  const bytes = new TextEncoder().encode(source).length;
  if (bytes > ACTIVEPRESS_MAX_BYTES) return { ok: false, reason: 'too-large', bytes };
  // Longer than any run of backticks inside, so no line of the document can close the fence.
  let longest = 0;
  for (const run of source.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = '`'.repeat(Math.max(4, longest + 1));
  // The line break before the closing fence belongs to the fence: the document's own last one stays.
  return { ok: true, block: `${fence}active-md\n${source}\n${fence}`, bytes };
}
