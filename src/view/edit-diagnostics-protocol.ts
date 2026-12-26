import type { RenderMessage } from '@vchernoy/remark-active';

export const MAX_SOURCE_BYTES = 1_000_000;
export const MAX_MESSAGES = 2000;
export const MAX_REPLY_BYTES = 256_000;
export type DiagnosticRequest = { text: string; locale: string };
export type DiagnosticReply = { kind: 'ready' } | { kind: 'result'; messages: RenderMessage[]; /** The document has quiz groups; absent also when it could not be rendered. */ quiz?: true } | { kind: 'unavailable' };
