/** Disabled #692 recipient transport. The endpoint is fixed at the trusted page
 * origin; the link cannot select a host/path. A production deployment/proxy is
 * a separate approval. No storage, logging, credentials/cookies or redirects. */
import type { LiveDocumentStore, LiveRead, LiveCommit, LiveMode } from '../view/live-document-session';
import { type LiveLinkCapability, newLiveId } from './live-share-link';
import { openLiveDocument, sealLiveDocument } from './keys';
import { LIVE_SEALED_MAX, LIVE_REVISION_MAX, liveRecord, liveBaseQuery, parseLiveIdentity,
  parseLiveContent, parseLiveEnvelope, sameLiveCopy, sameLiveIdentity, type LiveIdentity } from './live-share-protocol';

const RESPONSE_MAX = LIVE_SEALED_MAX + 4096;

/** Bounded response read. Malformed data is never surfaced/logged as an error string. */
export async function readLiveJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > RESPONSE_MAX) return undefined;
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch { return undefined; }
  finally { await reader.cancel().catch(() => undefined); }
}

export function trustedLiveOrigin(origin: string): string {
  const url = new URL(origin);
  if (url.origin !== origin || (url.protocol !== 'https:' && !(url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')))) throw new Error('Invalid live origin');
  return url.origin;
}

type Head = { identity: LiveIdentity; role: LiveMode };
export function parseActiveLiveHead(value: unknown): Head | undefined {
  const row = liveRecord(value), identity = parseLiveIdentity(row);
  if (!identity || (row?.role !== 'view' && row?.role !== 'edit')) return undefined;
  return { identity, role: row.role };
}

/** Caller passes current Location.origin and already consumed capability; no URL from it is used. */
export async function createRecipientLiveStore(origin: string, capability: LiveLinkCapability, fetchImpl: typeof fetch = fetch): Promise<LiveDocumentStore> {
  const endpoint = trustedLiveOrigin(origin) + '/api/v1/live/' + capability.identity.id;
  let key: CryptoKey | undefined = await capability.importKey();
  let grant: LiveLinkCapability | undefined = capability;
  const linkIdentity = capability.identity;
  let head: Head | undefined, sequence = 0;
  const fetchLive = async (method: 'GET' | 'PUT', path: string, signal: AbortSignal, body?: unknown) => {
    if (signal.aborted || !grant) throw new Error('Live request cancelled');
    return fetchImpl(endpoint + path, { method, signal, headers: { Authorization: grant.authorization(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body), mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
  };
  const denied = () => { head = undefined; return { kind: 'denied' as const }; };
  async function read(signal: AbortSignal): Promise<LiveRead> {
    const seq = ++sequence, currentRequest = () => !!grant && seq === sequence && !signal.aborted;
    try {
      const r = await fetchLive('GET', '', signal);
      if (!currentRequest()) return { kind: 'unavailable' };
      if (r.status === 401 || r.status === 403 || r.status === 404 || r.status === 410) return denied();
      if (!r.ok || signal.aborted) return { kind: 'unavailable' };
      const latest = parseActiveLiveHead(await readLiveJson(r));
      if (!currentRequest()) return { kind: 'unavailable' };
      if (!latest || !sameLiveCopy(linkIdentity, latest.identity)) return denied();
      if (head && (latest.identity.revision < head.identity.revision ||
          (latest.identity.revision === head.identity.revision && !sameLiveIdentity(latest.identity, head.identity)))) return denied();
      const exact = await fetchLive('GET', '/content?' + liveBaseQuery(latest.identity), signal);
      if (!currentRequest()) return { kind: 'unavailable' };
      if (exact.status === 401 || exact.status === 403 || exact.status === 404 || exact.status === 410) return denied();
      if (!exact.ok || signal.aborted) return { kind: 'unavailable' }; // including 409: poll again later
      const payload = liveRecord(await readLiveJson(exact)), current = parseActiveLiveHead(payload?.head), envelope = parseLiveEnvelope(payload?.content);
      if (!currentRequest()) return { kind: 'unavailable' };
      if (!current || !sameLiveIdentity(latest.identity, current.identity) || current.role !== latest.role || !envelope) return denied();
      if (!key) return { kind: 'unavailable' };
      const content = parseLiveContent(await openLiveDocument(key, current.identity, envelope));
      if (!currentRequest()) return { kind: 'unavailable' };
      if (!content) return denied();
      if (signal.aborted) return { kind: 'unavailable' };
      head = current;
      return { kind: 'snapshot', snapshot: { ...current, content } };
    } catch { return { kind: 'unavailable' }; }
  }
  async function commit(base: LiveIdentity, value: unknown, signal: AbortSignal): Promise<LiveCommit> {
    const seq = ++sequence, currentRequest = () => !!grant && seq === sequence && !signal.aborted;
    try {
      const copy = parseLiveIdentity(base), content = parseLiveContent(value);
      if (!copy || !content || !sameLiveCopy(linkIdentity, copy)) return { kind: 'conflict' };
      if (!head || head.role !== 'edit') return { kind: 'denied' };
      if (!sameLiveIdentity(copy, head.identity)) return { kind: 'conflict' };
      if (copy.revision >= LIVE_REVISION_MAX) return { kind: 'revision-limit' };
      if (signal.aborted) return { kind: 'unavailable' };
      const identity = { ...copy, revision: copy.revision + 1, commitId: newLiveId() };
      if (!key) return { kind: 'unavailable' };
      const envelope = await sealLiveDocument(key, identity, content);
      if (!currentRequest() || !parseLiveEnvelope(envelope)) return { kind: 'unavailable' };
      const { generation, revision, commitId, epoch } = copy;
      const r = await fetchLive('PUT', '', signal, { generation, revision, commitId, epoch, nextCommitId: identity.commitId, content: envelope });
      if (!currentRequest()) return { kind: 'unavailable' };
      if (r.status === 401 || r.status === 403 || r.status === 404 || r.status === 410) return denied();
      if (r.status === 409) {
        const error = liveRecord(await readLiveJson(r));
        if (!currentRequest()) return { kind: 'unavailable' };
        return error?.error === 'revision_limit' ? { kind: 'revision-limit' } : { kind: 'conflict' };
      }
      if (!r.ok || signal.aborted) return { kind: 'unavailable' };
      const ack = parseActiveLiveHead(await readLiveJson(r));
      if (!currentRequest()) return { kind: 'unavailable' };
      // The Worker may have committed before a malformed or misrouted ACK.
      // Preserve the verified head and require reconciliation, not denial.
      if (!ack || !sameLiveIdentity(ack.identity, identity) || ack.role !== 'edit') return { kind: 'unavailable' };
      if (signal.aborted) return { kind: 'unavailable' };
      head = ack;
      return { kind: 'saved', identity };
    } catch { return { kind: 'unavailable' }; }
  }
  return { read, commit, dispose() { ++sequence; head = undefined; grant = undefined; key = undefined; } };
}
