/**
 * Brotli decoding for `3.` share links (#421), loaded only when such a link is opened. Pure
 * JavaScript (brotli 1.3.3, about 60 KB gzipped with its built-in dictionary), so it also works
 * offline once cached and in Node for tests.
 */
import { BrotliDecompress } from 'brotli/dec/decode.js';
import { BrotliInput } from 'brotli/dec/streams.js';

const TOO_LARGE = Symbol('too-large');

/**
 * Decompress, refusing more than `maxBytes` of output. The decoder sizes its buffer from block
 * headers that the link controls, so both that growth and every write are capped (compression bombs).
 */
export function brotliDecompress(bytes: Uint8Array, maxBytes: number): Uint8Array | 'too-large' | undefined {
  let buffer: Uint8Array = new Uint8Array(Math.min(maxBytes, Math.max(1024, bytes.length * 8)));
  const output = {
    pos: 0,
    get buffer() { return buffer; },
    set buffer(next: Uint8Array) {
      if (next.length > maxBytes) throw TOO_LARGE;
      buffer = next;
    },
    write(chunk: Uint8Array, count: number) {
      if (output.pos + count > maxBytes) throw TOO_LARGE;
      if (output.pos + count > buffer.length) {
        const grown = new Uint8Array(Math.min(maxBytes, Math.max(output.pos + count, buffer.length * 2)));
        grown.set(buffer.subarray(0, output.pos));
        buffer = grown;
      }
      buffer.set(chunk.subarray(0, count), output.pos);
      output.pos += count;
      return count;
    },
  };
  try {
    BrotliDecompress(new BrotliInput(bytes), output);
  } catch (error) {
    return error === TOO_LARGE ? 'too-large' : undefined;
  }
  return buffer.slice(0, output.pos);
}
