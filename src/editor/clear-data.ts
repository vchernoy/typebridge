import { advanceLayoutEpoch } from '../host/layout-storage';
/** Content-only erasure (#257 step 4). Preferences and offline app assets are retained. */
import { invalidateSharedRemembering } from './shared-invalidation';
import { clearCreatedShortLinkText, OPENED_SHORT_STORAGE } from './short-link';
export const STORAGE_CLEAR_KEY = 'typebridge.storageClear.v1';
export const STORAGE_CLEAR_EVENT = 'typebridge-storage-cleared';
export type StorageClear = { nonce: string; documentId?: string; failed?: true };
const prefixes = ['typebridge.recovery.v1.', 'typebridge.pendingDraft.', 'typebridge.activeDraft.',
  'typebridge.writingPosition.v1.', 'typebridge.find.query.v1', 'typebridge.find.replace.v1', 'typebridge.drafts.v1', 'typebridge.reloadDiscard.', 'typebridge.reloadDiscardPending.',
  // Which local documents were saved to or opened from the account (#435); ids and revisions only.
  // …and the newest account revisions seen here (#446).
  'typebridge.accountLinks.v1', 'typebridge.accountSeen.v1',
  // The short link a tab opened, with its key and document (#568).
  OPENED_SHORT_STORAGE,
  // Which documents were offered Markdown, and that a tab began with the welcome's blank one (#764).
  'typebridge.markdownOffer.v1', 'typebridge.welcomeBlank.v1'];
export function clearContentMetadata(storage: Storage): void {
  for (const key of Object.keys(storage)) {
    if ((key === 'typebridge.host.windows.v1' || key.startsWith('typebridge.host.windows.v1.')) || prefixes.some(prefix => key.startsWith(prefix))) storage.removeItem(key);
  }
  clearCreatedShortLinkText(storage);
}
export function clearDocumentMetadata(storage: Storage, id: string): void {
  for (const key of Object.keys(storage)) {
    const raw = storage.getItem(key);
    if (key.startsWith('typebridge.activeDraft.') && raw === id) storage.removeItem(key);
    else if (key.startsWith('typebridge.writingPosition.v1.') && key.endsWith(id)) storage.removeItem(key);
    else if (key.startsWith('typebridge.pendingDraft.') || key.startsWith('typebridge.recovery.v1.')) {
      let item: { id?: string; documentId?: string } | null;
      try { item = JSON.parse(raw ?? 'null'); } catch { continue; /* Unrelated corrupt backup. */ }
      if (item?.id === id || item?.documentId === id) storage.removeItem(key);
    } else if ((key === 'typebridge.host.windows.v1' || key.startsWith('typebridge.host.windows.v1.')) && raw) {
      const layout = JSON.parse(raw);
      if (Array.isArray(layout.windows)) {
        for (const win of layout.windows) if (win.documentId === id) delete win.documentId;
        storage.setItem(key, JSON.stringify(layout));
      }
    }
  }
  // Last: this write may be refused, and the backups above must be gone by then.
  clearCreatedShortLinkText(storage, id);
}
export function parseStorageClear(value: unknown): StorageClear | undefined {
  if (!value || typeof value !== 'object') return;
  const v = value as Record<string, unknown>;
  if (typeof v.nonce !== 'string' || !v.nonce || (v.documentId !== undefined && (typeof v.documentId !== 'string' || !v.documentId))) return;
  if (v.failed !== undefined && v.failed !== true) return;
  return { nonce: v.nonce, ...(typeof v.documentId === 'string' ? { documentId: v.documentId } : {}), ...(v.failed ? { failed: true as const } : {}) };
}
let channel: BroadcastChannel | undefined;
let started = false;
const seen = new Set<string>();
function receive(value: unknown, local = false): void {
  const detail = parseStorageClear(value);
  if (!detail || seen.has(detail.nonce)) return;
  seen.add(detail.nonce);
  window.dispatchEvent(new CustomEvent(STORAGE_CLEAR_EVENT, { detail: { ...detail, local } }));
}
function start(): void {
  if (started) return; started = true;
  try { channel = new BroadcastChannel('typebridge.storage.v1'); channel.addEventListener('message', event => receive(event.data)); } catch { /* storage events remain available */ }
  window.addEventListener('storage', event => {
    if (event.key !== STORAGE_CLEAR_KEY) return;
    try { receive(JSON.parse(event.newValue ?? 'null')); } catch { /* Invalid notification. */ }
  });
}
export function onStorageClear(callback: (detail: StorageClear & { local: boolean }) => void): void {
  start(); window.addEventListener(STORAGE_CLEAR_EVENT, event => callback((event as CustomEvent<StorageClear & { local: boolean }>).detail));
}
export function notifyStorageClear(documentId?: string, failed = false): void {
  start(); const detail = { nonce: crypto.randomUUID(), ...(documentId ? { documentId } : {}), ...(failed ? { failed: true as const } : {}) };
  try { channel?.postMessage(detail); } catch { /* Optional channel. */ }
  try { localStorage.setItem(STORAGE_CLEAR_KEY, JSON.stringify(detail)); localStorage.removeItem(STORAGE_CLEAR_KEY); } catch { /* Optional transport. */ }
  receive(detail, true);
}
/** Deletion invalidates old connections/fences; it waits for transactions that already started. */
export function deleteContentDatabase(blocked: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    // Readers still decoding have no connection to receive versionchange. Cancel them
    // durably before deletion, rather than relying on the later clear notification.
    advanceLayoutEpoch(localStorage);
    invalidateSharedRemembering();
    const request = indexedDB.deleteDatabase('typebridge');
    request.onblocked = blocked;
    request.onsuccess = () => resolve(); request.onerror = () => reject(request.error);
  });
}
