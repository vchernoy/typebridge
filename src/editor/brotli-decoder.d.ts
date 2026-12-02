// brotli@1.3.3 ships no types for its decoder internals; these are the two parts share links use.
declare module 'brotli/dec/decode.js' {
  export function BrotliDecompress(
    input: unknown,
    output: { pos: number; buffer: Uint8Array; write(chunk: Uint8Array, count: number): number },
  ): void;
}
declare module 'brotli/dec/streams.js' {
  export class BrotliInput {
    constructor(buffer: Uint8Array);
  }
}
