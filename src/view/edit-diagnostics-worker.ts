import { renderActive } from '@vchernoy/remark-active';
import { MAX_MESSAGES, MAX_REPLY_BYTES, MAX_SOURCE_BYTES, type DiagnosticRequest, type DiagnosticReply } from './edit-diagnostics-protocol';

// The preview pipeline, without HTML mounting, input persistence, network or runtime side effects.
const utf8 = new TextEncoder();
self.addEventListener('message', ({ data }: MessageEvent<DiagnosticRequest>) => {
  let reply: DiagnosticReply = { kind: 'unavailable' };
  try {
    if (data.text.length <= MAX_SOURCE_BYTES && utf8.encode(data.text).length <= MAX_SOURCE_BYTES) {
      const { messages, quiz } = renderActive(data.text, { locale: data.locale, quizManifest: true });
      if (messages.length <= MAX_MESSAGES && utf8.encode(JSON.stringify(messages)).length <= MAX_REPLY_BYTES) {
        reply = { kind: 'result', messages, ...(quiz?.groups.length ? { quiz: true as const } : {}) };
      }
    }
  } catch { /* An unavailable check is not a clean document. Never send exceptions/source. */ }
  self.postMessage(reply);
});
self.postMessage({ kind: 'ready' });
