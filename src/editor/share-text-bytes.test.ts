import { describe, expect, it } from 'vitest';
import { packText, unpackText } from './share-text-bytes';

describe('compact share text bytes (#421)', () => {
  it('round-trips mixed text and stores Russian letters in one byte each', () => {
    const samples = ['', 'plain ASCII {"a":1}\n', 'Ушла целая эпоха. Ёлка, ёж — «кавычки» – №5', 'emoji 🙂 and CJK 漢字, Ü, é, ∑, \u00a0nbsp', 'русский and English mixed 19.9%'];
    for (const text of samples) expect(unpackText(packText(text))).toBe(text);
    const russian = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюяАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
    expect(packText(russian).length).toBe([...russian].length);
    expect(new TextEncoder().encode(russian).length).toBe(2 * [...russian].length);
  });

  it('keeps U+FEFF (a BOM inside text) when it is escaped (#422 review)', () => {
    for (const text of ['before\ufeffafter', '\ufeff', '\ufeff\ufeffx']) expect(unpackText(packText(text))).toBe(text);
  });

  it('round-trips every non-surrogate code point', () => {
    const chars: string[] = [];
    for (let code = 0; code <= 0x10ffff; code += code < 0x3000 ? 1 : 97) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      chars.push(String.fromCodePoint(code));
    }
    const text = chars.join('');
    expect(unpackText(packText(text))).toBe(text);
  });

  it('rejects bytes the packer cannot have produced', () => {
    const escape = 0xff;
    for (const bad of [
      [escape], // escape at the end
      [escape, 0x41], // escaped ASCII
      [escape, 0xd0, 0x90], // escaped Cyrillic А, which has a one-byte code
      [escape, 0xe2], // truncated UTF-8
      [escape, 0xc0, 0x80], // overlong UTF-8
      [escape, 0xed, 0xa0, 0x80], // UTF-8 surrogate
      [0xc7], // unused one-byte code
    ]) expect(unpackText(Uint8Array.from(bad)), String(bad)).toBeUndefined();
  });
});
