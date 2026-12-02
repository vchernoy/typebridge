/**
 * Moving local data from the old address to typebridge.net (#426). Browsers keep documents and
 * settings per address, so the old page (served by vchernoy/typebridge-redirect) runs
 * `migration/source.js` to read them and hands them to `migrate.html` here, browser to browser.
 * This module is the shared format and its validation; nothing in it touches storage.
 */
import { SHARE_PAYLOAD_MAX_CHARS } from '../editor/share-link';

/** The only address a move is accepted from. */
export const OLD_ORIGIN = 'https://typebridge.vchernoy.xyz';
/** Where documents move to. */
export const NEW_SITE = 'https://typebridge.net';
/** Recorded on the old address after a move, so it forwards from then on. */
export const MOVED_KEY = 'typebridge.movedTo.v1';

export const MOVE_FORMAT = 'typebridge-move';
export const MOVE_VERSION = 1;
export const MOVE_READY = 'typebridge-move-ready';
export const MOVE_DATA = 'typebridge-move-data';
export const MOVE_DONE = 'typebridge-move-done';

/** Settings worth carrying over: preferences people chose, not window layout or transient state. */
export const MOVED_SETTINGS = [
  'typebridge.appearance.v1',
  'typebridge.style.v1',
  'typebridge.sketch.v1',
  'typebridge.transliteration.enabled.v1',
  'typebridge.transliteration.shortcut.v1',
  'typebridge-rules-v1',
  'typebridge.editor.tabIndent.v1',
  'typebridge.autosave.v1',
  'typebridge.rememberShared.v1',
  'typebridge.welcomeSeen.v1',
] as const;

const MAX_DOCUMENTS = 10_000;
const MAX_TEXT_CHARS = 2_000_000;
const MAX_TOTAL_CHARS = 50_000_000;
const MAX_SETTING_CHARS = 100_000;
const TITLE_MAX = 150;

export type MovedDocument = { title: string; text: string; format: 'plain' | 'markdown'; private: boolean; updatedAt: number };
export type MoveData = {
  format: typeof MOVE_FORMAT;
  version: typeof MOVE_VERSION;
  documents: MovedDocument[];
  /** Received share-link payloads (`1.…`, `2.…`, `3.…`), validated again when remembered. */
  shared: string[];
  settings: Partial<Record<(typeof MOVED_SETTINGS)[number], string>>;
};

export type MoveSummary = { documents: number; skippedDocuments: number; shared: number; settings: number };

/** Validated move data, or a reason the page can show. Never throws. */
export function parseMoveData(value: unknown): { ok: true; data: MoveData } | { ok: false; reason: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'This is not TypeBridge move data.' };
  const raw = value as Record<string, unknown>;
  if (raw.format !== MOVE_FORMAT) return { ok: false, reason: 'This is not TypeBridge move data.' };
  if (raw.version !== MOVE_VERSION) return { ok: false, reason: 'This move data was made by a newer TypeBridge.' };
  if (!Array.isArray(raw.documents) || !Array.isArray(raw.shared) || !raw.settings || typeof raw.settings !== 'object' || Array.isArray(raw.settings)) {
    return { ok: false, reason: 'The move data is incomplete.' };
  }
  if (raw.documents.length > MAX_DOCUMENTS) return { ok: false, reason: 'There are too many documents to move at once.' };
  let total = 0;
  const documents: MovedDocument[] = [];
  for (const item of raw.documents) {
    if (!item || typeof item !== 'object') return { ok: false, reason: 'A document in the move data is damaged.' };
    const doc = item as Record<string, unknown>;
    if (typeof doc.title !== 'string' || typeof doc.text !== 'string' || doc.text.length > MAX_TEXT_CHARS) {
      return { ok: false, reason: 'A document in the move data is damaged or too large.' };
    }
    total += doc.text.length + doc.title.length;
    if (total > MAX_TOTAL_CHARS) return { ok: false, reason: 'The move data is too large.' };
    documents.push({
      title: doc.title.slice(0, TITLE_MAX),
      text: doc.text,
      format: doc.format === 'markdown' ? 'markdown' : 'plain',
      private: doc.private === true,
      updatedAt: typeof doc.updatedAt === 'number' && Number.isFinite(doc.updatedAt) && doc.updatedAt > 0 ? doc.updatedAt : Date.now(),
    });
  }
  const shared = raw.shared.filter((payload): payload is string => typeof payload === 'string' && payload.length <= SHARE_PAYLOAD_MAX_CHARS + 2);
  const settings: MoveData['settings'] = {};
  const given = raw.settings as Record<string, unknown>;
  for (const key of MOVED_SETTINGS) {
    const setting = given[key];
    if (typeof setting === 'string' && setting.length <= MAX_SETTING_CHARS) settings[key] = setting;
  }
  return { ok: true, data: { format: MOVE_FORMAT, version: MOVE_VERSION, documents, shared, settings } };
}
