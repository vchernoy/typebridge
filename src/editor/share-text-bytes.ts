/**
 * Compact text bytes for `3.` share links (#421). UTF-8 spends two bytes on every Cyrillic letter;
 * here the Russian alphabet and the dashes and quotes Russian text uses take one byte each, ASCII
 * stays as it is, and any other character is written as an escape byte followed by its UTF-8
 * bytes. Lossless for every well-formed string (JSON.stringify output always is).
 */

/** Characters with a one-byte code: А–я (U+0410–U+044F), then Ё, ё, —, –, «, », №. */
const EXTRA = ['Ё', 'ё', '—', '–', '«', '»', '№'];
const CYRILLIC_FIRST = 0x410;
const CYRILLIC_LAST = 0x44f;
const ONE_BYTE_FIRST = 0x80;
const EXTRA_FIRST = ONE_BYTE_FIRST + (CYRILLIC_LAST - CYRILLIC_FIRST + 1); // 0xC0
/** Followed by one character's UTF-8 bytes. */
const ESCAPE = 0xff;

const extraByte = new Map(EXTRA.map((char, index) => [char.codePointAt(0)!, EXTRA_FIRST + index]));
const encoder = new TextEncoder();

export function packText(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 5);
  let n = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code < 0x80) out[n++] = code;
    else if (code >= CYRILLIC_FIRST && code <= CYRILLIC_LAST) out[n++] = ONE_BYTE_FIRST + code - CYRILLIC_FIRST;
    else if (extraByte.has(code)) out[n++] = extraByte.get(code)!;
    else {
      out[n++] = ESCAPE;
      const bytes = encoder.encode(char);
      out.set(bytes, n);
      n += bytes.length;
    }
  }
  return out.subarray(0, n);
}

/** The text, or undefined for bytes packText cannot have produced. */
export function unpackText(bytes: Uint8Array): string | undefined {
  // ignoreBOM: an escaped U+FEFF is text, not a byte-order mark to strip (#422 review).
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const parts: string[] = [];
  let run = '';
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    if (byte < 0x80) run += String.fromCharCode(byte);
    else if (byte < EXTRA_FIRST) run += String.fromCharCode(CYRILLIC_FIRST + byte - ONE_BYTE_FIRST);
    else if (byte < EXTRA_FIRST + EXTRA.length) run += EXTRA[byte - EXTRA_FIRST];
    else if (byte === ESCAPE) {
      const lead = bytes[i + 1];
      const length = lead === undefined ? 0 : lead >= 0xf0 && lead <= 0xf4 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc2 && lead < 0xe0 ? 2 : 0;
      if (!length || i + 1 + length > bytes.length) return undefined;
      let char: string;
      try { char = decoder.decode(bytes.subarray(i + 1, i + 1 + length)); } catch { return undefined; }
      const code = char.codePointAt(0)!;
      // Only what packText escapes: one non-ASCII character without a one-byte code.
      if ([...char].length !== 1 || code < 0x80 || (code >= CYRILLIC_FIRST && code <= CYRILLIC_LAST) || extraByte.has(code)) return undefined;
      run += char;
      i += length;
    } else return undefined;
    if (run.length > 4096) { parts.push(run); run = ''; }
  }
  parts.push(run);
  return parts.join('');
}
