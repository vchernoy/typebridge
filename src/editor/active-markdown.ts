/** Whether text is written for Preview (#764): it holds a calculation or an ActiveMD control. */

/** A code fence and the first word after it. A backtick fence has no other backtick on its line. */
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})[ \t]*(\S*)/;
/** `::slider[…]`, `::edit{…}`, `:::radio[…]{…}` or `:::details` alone, also inside a quote. */
const BLOCK_DIRECTIVE = /^[ \t>]*(?:::[a-z][a-z-]*[[{]|:{3,}[a-z][a-z-]*(?:[[{]|\s*$))/;
/** ActiveMD's directives inside a line of text, with their first closing bracket. */
const TEXT_DIRECTIVE = /(?:^|[^:\\]):(?:answer|checkbox|edit|input|mark|meter|slider|value)[[{][^\]}]{0,200}[\]}]/;
/** Enough of a line to see its fence, so a crafted long line stays quick to check. */
const FENCE_LINE_MAX = 200;

/**
 * True for a closed ```` ```calc ```` block or an ActiveMD directive outside other code blocks.
 * This decides only whether to offer Preview; the renderer has the real parser.
 */
export function holdsActiveMarkdown(text: string): boolean {
  let open = '';
  let calc = false;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const [, marker = '', word = ''] = FENCE.exec(line.slice(0, FENCE_LINE_MAX)) ?? [];
    if (open) {
      if (word || marker[0] !== open[0] || marker.length < open.length) continue;
      if (calc) return true;
      open = '';
    } else if (marker) {
      open = marker;
      calc = word === 'calc';
    } else if (BLOCK_DIRECTIVE.test(line) || TEXT_DIRECTIVE.test(line)) return true;
  }
  return false;
}
