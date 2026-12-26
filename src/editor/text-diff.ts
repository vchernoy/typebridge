/**
 * Compare two texts for the History dialog (#37): by line first, then by word inside each changed
 * block, because a paragraph is one long line. A block too long for that is compared by sentence,
 * then by word inside each changed sentence. Pure; the caller shows a text without highlighting
 * when `diffText` finds the texts too large.
 */
export type DiffPart = { kind: 'same' | 'old' | 'new'; text: string };
/** A change and the unchanged text that follows it. */
type Step = { old: string; new: string; same: string };

/** Longer texts are not compared. */
export const DIFF_MAX_CHARS = 500_000;
/** Cells of one comparison table; two blocks of 2,000 lines or words just fit. */
const MAX_CELLS = 4_000_000;
/** All tables of one comparison together, so that many changed blocks stay fast too. */
const TOTAL_CELLS = 12_000_000;

const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const wordsOf = (text: string): string[] => text.match(/\p{L}[\p{L}\p{M}\p{N}'’-]*|\p{N}+|\s+|[^\p{L}\p{N}\s]/gu) ?? [];

const sentencesOf = (text: string): string[] => text.match(/[^.!?…\n]*[.!?…\n]+\s*|[^.!?…\n]+$/g) ?? [];

/** Longest common subsequence of two token lists, or undefined when its table would be too large. */
function compare(a: readonly string[], b: readonly string[], budget: { cells: number }): Step[] | undefined {
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - start, m = endB - start, cells = (n + 1) * (m + 1);
  if (n && m) {
    if (cells > MAX_CELLS || cells > budget.cells) return undefined;
    budget.cells -= cells;
  }
  const steps: Step[] = [{ old: '', new: '', same: a.slice(0, start).join('') }];
  const step = (): Step => {
    const last = steps.at(-1)!;
    if (!last.same) return last;
    const next = { old: '', new: '', same: '' };
    steps.push(next);
    return next;
  };
  let i = 0, j = 0;
  if (n && m) {
    // common[i * width + j]: length of the longest common part of a from i and b from j. It is at
    // most the shorter side, which MAX_CELLS keeps far below 65,536.
    const width = m + 1, common = new Uint16Array(cells);
    for (let x = n - 1; x >= 0; x--) {
      for (let y = m - 1; y >= 0; y--) {
        common[x * width + y] = a[start + x] === b[start + y] ? common[(x + 1) * width + y + 1]! + 1
          : Math.max(common[(x + 1) * width + y]!, common[x * width + y + 1]!);
      }
    }
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) { steps.at(-1)!.same += a[start + i]; i++; j++; }
      else if (common[(i + 1) * width + j]! >= common[i * width + j + 1]!) step().old += a[start + i++];
      else step().new += b[start + j++];
    }
  }
  if (i < n) step().old += a.slice(start + i, endA).join('');
  if (j < m) step().new += b.slice(start + j, endB).join('');
  steps.at(-1)!.same += a.slice(endA).join('');
  return steps;
}

/** Words inside one changed block; the whole block when it is too large or has little in common. */
function refine(block: Step, budget: { cells: number }, sentence = false): Step[] {
  if (!block.old || !block.new) return [block];
  const words = compare(wordsOf(block.old), wordsOf(block.new), budget)
    ?? (sentence ? undefined : compare(sentencesOf(block.old), sentencesOf(block.new), budget)?.flatMap(step => refine(step, budget, true)));
  if (!words) return [block];
  const letters = (text: string): number => text.replace(/\s+/g, '').length;
  const same = words.reduce((sum, step) => sum + letters(step.same), 0);
  if (same < 0.3 * Math.min(letters(block.old), letters(block.new))) return [block];
  // Two replaced words with only a space between them read better as one replacement.
  const joined: Step[] = [];
  for (const step of words) {
    const last = joined.at(-1);
    if (last && !last.same.trim() && last.old && last.new && step.old && step.new) {
      last.old += last.same + step.old; last.new += last.same + step.new; last.same = step.same;
    } else joined.push({ ...step });
  }
  joined.at(-1)!.same += block.same;
  return joined;
}

/**
 * The parts of both texts in order: joining `same` and `old` gives `before`, joining `same` and
 * `new` gives `after`. Undefined when the texts are too large to compare.
 */
export function diffText(before: string, after: string): DiffPart[] | undefined {
  if (before.length > DIFF_MAX_CHARS || after.length > DIFF_MAX_CHARS) return undefined;
  const budget = { cells: TOTAL_CELLS };
  const steps = compare(linesOf(before), linesOf(after), budget)?.flatMap(step => refine(step, budget));
  if (!steps) return undefined;
  const parts: DiffPart[] = [];
  for (const step of steps) {
    for (const kind of ['old', 'new', 'same'] as const) {
      const text = step[kind], last = parts.at(-1);
      if (!text) continue;
      if (last?.kind === kind) last.text += text; else parts.push({ kind, text });
    }
  }
  return parts;
}

/**
 * Shorten a long unchanged part to the lines next to a change: `head` continues the change before
 * it, `tail` leads to the change after it. Undefined when there is little to hide.
 */
export function foldSame(text: string, first: boolean, last: boolean): { head: string; hidden: number; tail: string } | undefined {
  const lines = linesOf(text);
  const head = first ? 0 : 2, tail = last ? 0 : 2;
  const hidden = lines.length - head - tail;
  if (hidden < 3) return undefined;
  return { head: lines.slice(0, head).join(''), hidden, tail: lines.slice(lines.length - tail).join('') };
}
