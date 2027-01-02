/** Disabled owner operations for #692. Keep owner JWT/account key separate from
 * anonymous capability. Create/reissue return the explicit share href only after
 * successful CAS; revoke and Save Back are never automatic or part of polling. */
import { AccountError, type AccountDispatchGuard } from './client';
import type { Account } from './account';
import { generateKey, openLiveDocument, sealLiveDocument, unwrapLiveKey, wrapLiveKey } from './keys';
import { liveShareHref, liveTokenHash, newLiveId, newLiveToken, type LiveLinkIdentity } from './live-share-link';
import { readConfirmedOriginal, readOwnedLiveRevision, type ConfirmedOriginal, type OwnerAccount, type ReviewedLiveRevision } from './live-share-document';
import { LIVE_REVISION_MAX, liveRecord, parseLiveContent, parseLiveEnvelope, parseLiveIdentity, sameLiveCopy, sameLiveIdentity, type LiveIdentity } from './live-share-protocol';
import { parseActiveLiveHead } from './live-share-transport';
import type { AccountDocumentContent } from './documents';
import { LIVE_RATE_BACKOFF_MS, type LiveDocumentStore, type LiveCommit, type LiveMode, type LiveRead, type LiveWriteContext, type LiveSnapshot } from '../view/live-document-session';
import { unlockStamp } from './unlock-identity';
import type { OwnerLaunchDescriptor } from '../view/live-owner-descriptor';
import type { Unlocked } from './session';

export type LiveOwnerResult =
  | { kind: 'shared'; identity: LiveIdentity; href: string }
  | { kind: 'revoked'; identity: LiveIdentity }
  /** `key-changed`: the account's master key is no longer this page's. */
  | { kind: 'conflict' | 'denied' | 'revision-limit' | 'owner-limit' | 'key-changed' }
  | { kind: 'unavailable'; attemptedIdentity?: LiveIdentity };

const contentEquals = (a: AccountDocumentContent, b: AccountDocumentContent) => a.title === b.title && a.text === b.text && a.format === b.format;
const checkedAccount = (account: OwnerAccount, keyId: string): Unlocked | null => {
  const unlocked = account.use(); return unlocked?.keyId === keyId ? unlocked : null;
};
const active = (account: OwnerAccount, unlocked: Unlocked, signal?: AbortSignal, guard?: AccountDispatchGuard) => account.unlocked === unlocked && !signal?.aborted && (!guard || guard());
const deniedError = (e: unknown) => e instanceof AccountError && [401, 403, 404, 410].includes(e.status);
const conflictError = (e: unknown) => e instanceof AccountError && e.status === 409;
function failure(e: unknown): LiveOwnerResult {
  return { kind: deniedError(e) ? 'denied' : e instanceof AccountError && e.code === 'revision_limit' ? 'revision-limit' : e instanceof AccountError && e.code === 'owner_limit' ? 'owner-limit' : e instanceof AccountError && e.code === 'wrong_key' ? 'key-changed' : conflictError(e) ? 'conflict' : 'unavailable' };
}
function sameOriginal(a: ConfirmedOriginal, b: ConfirmedOriginal) {
  return a.id === b.id && a.keyId === b.keyId && a.revision === b.revision && a.fingerprint === b.fingerprint && contentEquals(a.content, b.content);
}
function sameReviewed(a: ReviewedLiveRevision, b: ReviewedLiveRevision) {
  return a.keyId === b.keyId && a.originalId === b.originalId && a.grantPresent === b.grantPresent && a.originalDeleted === b.originalDeleted && sameLiveIdentity(a.identity, b.identity) && contentEquals(a.content, b.content);
}

async function createGrant(unlocked: Unlocked, identity: LiveIdentity, originalId: string, content: AccountDocumentContent, role: LiveMode, expiresAt: number, editorPath: string) {
  if (!Number.isSafeInteger(expiresAt) || expiresAt < 1 || (role !== 'view' && role !== 'edit')) throw new Error('Invalid live grant');
  const key = await generateKey(), token = newLiveToken();
  // Build href before sending; only return it after verified acceptance.
  const href = await liveShareHref(editorPath, identity, token, key);
  const wrappedKey = await wrapLiveKey(unlocked.masterKey, key, identity.id, identity.generation, identity.epoch, originalId);
  const sealed = await sealLiveDocument(key, identity, content);
  if (!parseLiveEnvelope(sealed)) throw new Error('Live snapshot exceeds bound');
  const grant = { keyId: unlocked.keyId, tokenHash: await liveTokenHash(token), role, expiresAt, wrappedKey, content: sealed, nextCommitId: identity.commitId };
  return { href, grant };
}
function acceptedShare(answer: unknown, expected: LiveIdentity, originalId: string, role: LiveMode): boolean {
  const head = parseActiveLiveHead(answer), data = liveRecord(answer);
  return !!head && sameLiveIdentity(head.identity, expected) && head.role === role && data?.originalId === originalId && data.grantPresent === true;
}

/** From an explicitly confirmed existing private account document (not an
 * arbitrary local draft). The server independently verifies exact original CAS. */
export async function createOwnedLiveShare(account: OwnerAccount, original: ConfirmedOriginal, editorPath: string, role: LiveMode, expiresAt: number, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<LiveOwnerResult> {
  if (signal?.aborted || (guard && !guard())) return { kind: 'denied' };
  const unlocked = checkedAccount(account, original.keyId);
  if (!unlocked) return { kind: 'denied' };
  let attemptedIdentity: LiveIdentity | undefined;
  try {
    const fresh = await readConfirmedOriginal(account, original.id);
    if (!sameOriginal(original, fresh)) return { kind: 'conflict' };
    const identity: LiveIdentity = { id: newLiveId(), generation: newLiveId(), revision: 1, commitId: newLiveId(), epoch: 1 };
    const { href, grant } = await createGrant(unlocked, identity, fresh.id, fresh.content, role, expiresAt, editorPath);
    if (!active(account, unlocked, signal, guard)) return { kind: 'denied' };
    attemptedIdentity = identity;
    const response = await account.client.liveOwnerCreate(identity.id, { ...grant, generation: identity.generation,
      original: { id: fresh.id, revision: fresh.revision, fingerprint: fresh.fingerprint } }, signal, () => active(account, unlocked, signal, guard));
    if (!active(account, unlocked, signal, guard) || !acceptedShare(response, identity, fresh.id, role)) return { kind: 'unavailable', attemptedIdentity };
    return { kind: 'shared', identity, href };
  } catch (e) { const result = failure(e); return result.kind === 'unavailable' && attemptedIdentity ? { ...result, attemptedIdentity } : result; }
}

export type ReviewedLiveGrant = Pick<ReviewedLiveRevision, 'identity' | 'originalId' | 'keyId' | 'grantPresent' | 'originalDeleted'>;

/** Explicit revocation is an authorization CAS, not a content write. The
 * reviewed epoch remains the target even if guests advance the revision.
 * No decrypt/re-read of an exact content snapshot is needed to end access. */
export async function revokeOwnedLiveShare(account: OwnerAccount, reviewed: ReviewedLiveGrant, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<LiveOwnerResult> {
  if (signal?.aborted || (guard && !guard())) return { kind: 'denied' };
  const unlocked = unlockStamp(account.use()), expected = parseLiveIdentity(reviewed.identity);
  if (!unlocked || unlocked.keyId !== reviewed.keyId) return { kind: 'denied' };
  if (!expected || !reviewed.grantPresent || !/^[A-Za-z0-9_-]{1,64}$/.test(reviewed.originalId)) return { kind: 'conflict' };
  const current = () => unlockStamp(account.unlocked) === unlocked && !signal?.aborted && (guard?.() ?? true);
  try {
    const scope = { generation: expected.generation, epoch: expected.epoch, originalId: reviewed.originalId };
    const response = liveRecord(await account.client.liveOwnerRevoke(expected.id, scope, signal, current)), identity = parseLiveIdentity(response);
    if (!current() || !identity || !sameLiveCopy(expected, identity) || identity.revision < expected.revision ||
        (identity.revision === expected.revision && !sameLiveIdentity(identity, expected)) ||
        (identity.revision > expected.revision && identity.commitId === expected.commitId) ||
        response?.grantPresent !== false || response.role !== null || response.expiresAt !== null || response.originalId !== reviewed.originalId) return { kind: 'unavailable' };
    return { kind: 'revoked', identity };
  } catch (e) { return failure(e); }
}

/** Reissue changes token AND encryption key/epoch, retaining the exact reviewed content and immutable original binding. */
export async function reissueOwnedLiveShare(account: OwnerAccount, reviewed: ReviewedLiveRevision, editorPath: string, role: LiveMode, expiresAt: number, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<LiveOwnerResult> {
  if (signal?.aborted || (guard && !guard())) return { kind: 'denied' };
  const unlocked = checkedAccount(account, reviewed.keyId);
  if (!unlocked) return { kind: 'denied' };
  try {
    const fresh = await readOwnedLiveRevision(account, reviewed.identity);
    if (fresh.originalDeleted || !sameReviewed(reviewed, fresh)) return { kind: 'conflict' };
    if (fresh.identity.revision >= LIVE_REVISION_MAX) return { kind: 'revision-limit' };
    const identity = { ...fresh.identity, revision: fresh.identity.revision + 1, epoch: fresh.identity.epoch + 1, commitId: newLiveId() };
    const { href, grant } = await createGrant(unlocked, identity, fresh.originalId, fresh.content, role, expiresAt, editorPath);
    if (!active(account, unlocked, signal, guard)) return { kind: 'denied' };
    const response = await account.client.liveOwnerReissue(identity.id, { ...fresh.identity, ...grant }, signal, () => active(account, unlocked, signal, guard));
    if (!active(account, unlocked, signal, guard) || !acceptedShare(response, identity, fresh.originalId, role)) return { kind: 'unavailable' };
    return { kind: 'shared', identity, href };
  } catch (e) { return failure(e); }
}

/** Explicit independent continuation of a reviewed, revoked exhausted
 * copy. The Worker binds it to the same original and one exact cap source;
 * neither old snapshot/history nor private original is changed. */
export async function continueOwnedLiveShare(account: OwnerAccount, reviewed: ReviewedLiveRevision, editorPath: string, role: LiveMode, expiresAt: number, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<LiveOwnerResult> {
  if (signal?.aborted || (guard && !guard())) return { kind: 'denied' };
  const unlocked = checkedAccount(account, reviewed.keyId);
  if (!unlocked) return { kind: 'denied' };
  if (reviewed.identity.revision !== LIVE_REVISION_MAX || reviewed.grantPresent) return { kind: 'conflict' };
  let attemptedIdentity: LiveIdentity | undefined;
  try {
    const fresh = await readOwnedLiveRevision(account, reviewed.identity);
    if (fresh.originalDeleted || !sameReviewed(reviewed, fresh) || fresh.grantPresent) return { kind: 'conflict' };
    const identity: LiveIdentity = { id: newLiveId(), generation: newLiveId(), revision: 1, commitId: newLiveId(), epoch: 1 };
    const { href, grant } = await createGrant(unlocked, identity, fresh.originalId, fresh.content, role, expiresAt, editorPath);
    if (!active(account, unlocked, signal, guard)) return { kind: 'denied' };
    attemptedIdentity = identity;
    const response = await account.client.liveOwnerContinue(identity.id, { ...grant, generation: identity.generation,
      source: { ...fresh.identity, originalId: fresh.originalId } }, signal, () => active(account, unlocked, signal, guard));
    if (!active(account, unlocked, signal, guard) || !acceptedShare(response, identity, fresh.originalId, role) ||
        liveRecord(response)?.continuedFrom !== fresh.identity.id) return { kind: 'unavailable', attemptedIdentity };
    return { kind: 'shared', identity, href };
  } catch (e) { const result = failure(e); return result.kind === 'unavailable' && attemptedIdentity ? { ...result, attemptedIdentity } : result; }
}

/** Active owner editor store. Guest View role restricts guests, not the owner.
 * Owner keys come from owner-only wrapped metadata, never from a guest URL.
 * Closed/reissued epochs stop this session; owner historical/read/Save Back
 * remain separate explicit operations. */
export type LiveOwnerAccount = OwnerAccount & Pick<Account, 'onChange'>;

export function createOwnerLiveStore(account: LiveOwnerAccount, pin: LiveLinkIdentity, binding?: OwnerLaunchDescriptor, guard: AccountDispatchGuard = () => true): LiveDocumentStore {
  const pinned = { ...pin }, openingUnlock = binding ? unlockStamp(account.unlocked) : undefined;
  const selected = binding && { ...binding, identity: { ...binding.identity } };
  let cached: { identity: LiveIdentity; key: CryptoKey; stamp: NonNullable<ReturnType<typeof unlockStamp>>; originalId: string; snapshot?: LiveSnapshot; wrapped?: string; grantRole?: LiveMode; expiresAt?: unknown; size?: unknown } | undefined, sequence = 0, disposed = false, bindingEnded = false;
  const bindingActive = () => {
    const valid = !disposed && !bindingEnded && guard() && (!selected || (!!openingUnlock && unlockStamp(account.unlocked) === openingUnlock &&
      openingUnlock.keyId === selected.keyId && sameLiveCopy(pinned, selected.identity)));
    if (!valid) { cached = undefined; if (selected) bindingEnded = true; }
    return valid;
  };
  const atLeast = (identity: LiveIdentity) => !selected || (identity.revision >= selected.identity.revision &&
    (identity.revision !== selected.identity.revision || sameLiveIdentity(identity, selected.identity)));
  // Hidden windows may not poll again for hours. Forget the cached epoch
  // key immediately when the real Account locks/signs out/changes unlock.
  const unsubscribe = account.onChange(state => {
    const current = unlockStamp(account.unlocked);
    if (selected && (state.kind !== 'unlocked' || current !== openingUnlock)) bindingEnded = true;
    if (bindingEnded || state.kind !== 'unlocked' || (cached && current !== cached.stamp)) { cached = undefined; sequence++; }
  });
  const denied = () => { cached = undefined; return { kind: 'denied' as const }; };
  async function read(signal: AbortSignal): Promise<LiveRead> {
    const seq = ++sequence, currentRequest = () => !disposed && seq === sequence && !signal.aborted && bindingActive();
    // Background polling is NOT account activity. Getter enforces elapsed idle
    // lock without renewing it; explicit create/edit/revoke/Save Back use use().
    if (disposed || !bindingActive()) return denied();
    const stamp = unlockStamp(account.unlocked);
    if (!stamp) return denied();
    const sameUnlock = () => unlockStamp(account.unlocked) === stamp;
    try {
      if (signal.aborted) return { kind: 'unavailable' };
      const inspected = await account.client.liveOwnerHead(pinned.id, signal, () => currentRequest() && sameUnlock(), true), latest = parseActiveLiveHead(inspected);
      if (!currentRequest()) return { kind: 'unavailable' };
      if (!latest || !sameLiveCopy(pinned, latest.identity) || !atLeast(latest.identity) ||
          (selected && liveRecord(inspected)?.originalId !== selected.originalId)) return denied();
      if (cached && (latest.identity.revision < cached.identity.revision ||
          (latest.identity.revision === cached.identity.revision && !sameLiveIdentity(latest.identity, cached.identity)))) return denied();
      if (!sameUnlock()) return denied();
      const inspectedWrap = parseLiveEnvelope(liveRecord(inspected)?.wrappedKey);
      const inspectedOriginal = liveRecord(inspected)?.originalId;
      if (cached?.snapshot && cached.stamp === stamp && sameLiveIdentity(latest.identity, cached.snapshot.identity) &&
          inspectedOriginal === cached.originalId && inspectedWrap && JSON.stringify(inspectedWrap) === cached.wrapped &&
          latest.role === cached.grantRole && liveRecord(inspected)?.expiresAt === cached.expiresAt && liveRecord(inspected)?.size === cached.size)
        return { kind: 'snapshot', snapshot: { ...cached.snapshot, identity: { ...cached.snapshot.identity }, content: { ...cached.snapshot.content } } };
      if (cached) cached.snapshot = undefined;
      const reply = liveRecord(await account.client.liveOwnerContent(pinned.id, latest.identity, signal, () => currentRequest() && sameUnlock()));
      const current = parseActiveLiveHead(reply?.head), metadata = liveRecord(reply?.head), envelope = parseLiveEnvelope(reply?.content);
      const wrapped = parseLiveEnvelope(metadata?.wrappedKey);
      if (!currentRequest()) return { kind: 'unavailable' };
      if (!current || !sameLiveIdentity(current.identity, latest.identity) || latest.role !== current.role || !envelope || !wrapped ||
          typeof metadata?.originalId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(metadata.originalId) ||
          (selected && metadata.originalId !== selected.originalId) || (cached && metadata.originalId !== cached.originalId)) return denied();
      // Read the master key only for the crypto operation, not across network
      // waits or in a lifetime closure. Recheck the opaque stamp before use.
      if (!sameUnlock()) return denied();
      const key = await unwrapLiveKey(account.unlocked!.masterKey, current.identity.id, current.identity.generation, current.identity.epoch, metadata.originalId, wrapped);
      const content = parseLiveContent(await openLiveDocument(key, current.identity, envelope));
      if (!currentRequest()) return { kind: 'unavailable' };
      if (!content || !sameUnlock()) return denied();
      const snapshot: LiveSnapshot = { identity: current.identity, role: 'edit', content };
      cached = { identity: current.identity, key, stamp, originalId: metadata.originalId, snapshot, wrapped: JSON.stringify(wrapped), grantRole: current.role, expiresAt: metadata.expiresAt, size: metadata.size };
      return { kind: 'snapshot', snapshot: { ...snapshot, identity: { ...snapshot.identity }, content: { ...snapshot.content } } };
    } catch (e) { return currentRequest() && deniedError(e) ? denied() : { kind: 'unavailable', ...(e instanceof AccountError && e.status === 429 ? { retryAfterMs: LIVE_RATE_BACKOFF_MS } : {}) }; }
  }
  async function commit(base: LiveIdentity, value: AccountDocumentContent, signal: AbortSignal, context: LiveWriteContext = 'manual'): Promise<LiveCommit> {
    const seq = ++sequence, currentRequest = () => !disposed && seq === sequence && !signal.aborted && bindingActive();
    if (disposed || !bindingActive() || selected?.mode === 'view') return denied();
    // Only explicit owner actions renew the idle timer; retry timers and
    // autosave are not evidence of a person using the account.
    const stamp = unlockStamp(context === 'auto' ? account.unlocked : account.use());
    if (!cached || !stamp || stamp !== cached.stamp) return denied();
    const sameUnlock = () => unlockStamp(account.unlocked) === stamp;
    const priorIdentity = cached.identity, originalId = cached.originalId;
    try {
      const copy = parseLiveIdentity(base), content = parseLiveContent(value);
      if (!copy || !content || !sameLiveCopy(pinned, copy) || !sameLiveIdentity(priorIdentity, copy)  ) return { kind: 'conflict' };
      if (copy.revision >= LIVE_REVISION_MAX) return { kind: 'revision-limit' };
      const next = { ...copy, revision: copy.revision + 1, commitId: newLiveId() };
      const envelope = await sealLiveDocument(cached.key, next, content);
      if (!currentRequest() || !parseLiveEnvelope(envelope) || !sameUnlock()) return { kind: 'unavailable' };
      cached.snapshot = undefined; // reconcile a possibly committed write via exact content
      const response = await account.client.liveOwnerPut(pinned.id, { ...copy, nextCommitId: next.commitId, content: envelope }, signal, () => currentRequest() && sameUnlock());
      const ack = parseActiveLiveHead(response), metadata = liveRecord(response);
      if (!currentRequest()) return { kind: 'unavailable' };
      // The server might already have accepted the write. After-dispatch lock
      // means unknown acknowledgement, never 'the server refused/rolled back'.
      if (!sameUnlock()) { cached = undefined; return { kind: 'unavailable' }; }
      // An invalid success reply is not an authorization denial. Keep the last
      // verified baseline so a subsequent authenticated read can reconcile.
      if (!ack || !sameLiveIdentity(next, ack.identity) || metadata?.originalId !== originalId) return { kind: 'unavailable' };
      if (!cached || cached.stamp !== stamp || !sameLiveIdentity(cached.identity, priorIdentity)) return { kind: 'unavailable' };
      cached = { ...cached, identity: next };
      return { kind: 'saved', identity: next };
    } catch (e) {
      if (e instanceof AccountError && e.code === 'locked_before_dispatch') return { kind: 'denied' };
      return !currentRequest() ? { kind: 'unavailable' } : deniedError(e) ? denied() : e instanceof AccountError && e.code === 'revision_limit' ? { kind: 'revision-limit' } : conflictError(e) ? { kind: 'conflict' } : { kind: 'unavailable', ...(e instanceof AccountError && e.status === 429 ? { retryAfterMs: LIVE_RATE_BACKOFF_MS } : {}) };
    }
  }
  return { read, commit, dispose: () => { disposed = true; cached = undefined; sequence++; unsubscribe(); } };
}
