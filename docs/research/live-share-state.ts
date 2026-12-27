/**
 * Experimental, offline-only Live Share state model for #692.
 * No app imports, I/O, encryption, account credentials, or server authorization.
 * This is a proposal, not imported by the browser/server application.
 * The matching unit test is tests/live-share-research.test.ts.
 */
export type Role = "view" | "edit";
export type Mode = "rendered" | "edit";
export type Head = Readonly<{
  documentId: string;
  generation: string;
  revision: number;
  commitId: string;
  epoch: number;
}>;
export type Document = Readonly<{ head: Head; source: string }>;
// Offline uniqueness ledger. A production implementation must enforce issuance
// atomically with persistence; the model is seeded with the initial commit.
export type Share = Readonly<{ document: Document; role: Role | null; usedCommitIds: ReadonlySet<string> }>;
export type Tab = Readonly<{
  mode: Mode;
  role: Role;
  base: Document;
  draft: string | null;
  pending: Document | null;
  visible: boolean;
  online: boolean;
  activeRequest: number | null;
  sequence: number;
}>;
const same = (a: Head, b: Head) =>
  a.documentId === b.documentId &&
  a.generation === b.generation &&
  a.revision === b.revision &&
  a.commitId === b.commitId &&
  a.epoch === b.epoch;
const newer = (a: Head, b: Head) =>
  a.documentId === b.documentId &&
  a.generation === b.generation &&
  a.epoch === b.epoch &&
  a.revision > b.revision &&
  a.commitId !== b.commitId;
export function createTab(base: Document, role: Role, mode: Mode): Tab {
  return {
    mode: role === "view" ? "rendered" : mode,
    role,
    base,
    draft: null,
    pending: null,
    visible: true,
    online: true,
    activeRequest: null,
    sequence: 0,
  };
}
export function changeMode(t: Tab, mode: Mode): Tab {
  // Dirty editors must not silently discard their draft on switching modes.
  if (t.role === "view" || t.draft !== null) return t;
  return { ...t, mode };
}
export function setAvailability(t: Tab, visible: boolean, online: boolean): Tab {
  // A late poll result must be ignored after cancellation/visibility changes.
  return { ...t, visible, online, activeRequest: visible && online ? t.activeRequest : null };
}
export function beginPoll(t: Tab): Tab {
  if (!t.visible || !t.online || t.activeRequest !== null) return t;
  const sequence = t.sequence + 1;
  return { ...t, sequence, activeRequest: sequence };
}
export function finishPoll(t: Tab, request: number, remote: Document | null): Tab {
  if (t.activeRequest !== request) return t;
  const n = { ...t, activeRequest: null };
  if (!remote || !newer(remote.head, t.base.head)) return n;
  if (t.pending && !newer(remote.head, t.pending.head)) return n;
  if (t.draft !== null) return { ...n, pending: remote };
  return { ...n, base: remote, pending: null };
}
export function edit(t: Tab, draft: string): Tab {
  if (t.role !== "edit" || t.mode !== "edit") return t;
  return { ...t, draft };
}
export function resolveByReload(t: Tab): Tab {
  // Explicit user action after a conflict.
  return t.pending ? { ...t, base: t.pending, draft: null, pending: null } : t;
}
export function save(s: Share, expected: Head, source: string, nextCommit: string): Share | null {
  // The production server must additionally authenticate an active capability and
  // check expiry, token, epoch, and this exact CAS atomically in persistent storage.
  if (s.role !== "edit" || !same(s.document.head, expected) || !nextCommit || s.usedCommitIds.has(nextCommit))
    return null;
  return {
    ...s,
    usedCommitIds: new Set([...s.usedCommitIds, nextCommit]),
    document: { head: { ...expected, revision: expected.revision + 1, commitId: nextCommit }, source },
  };
}
export function acceptOwnSave(t: Tab, expected: Head, sent: string, saved: Document): Tab {
  // User may keep typing while an earlier save is in flight.
  if (
    !same(t.base.head, expected) ||
    !newer(saved.head, expected) ||
    saved.head.revision !== expected.revision + 1 ||
    saved.source !== sent
  )
    return t;
  const pending = t.pending && newer(t.pending.head, saved.head) ? t.pending : null;
  // A clean client can follow the later revision; a dirty client retains its draft.
  const draft = t.draft === sent ? null : t.draft;
  return { ...t, draft, base: draft === null && pending ? pending : saved, pending: draft === null ? null : pending };
}
export function revoke(s: Share, expected: Head): Share | null {
  return s.role !== null && same(s.document.head, expected) ? { ...s, role: null } : null;
}
export function reissue(s: Share, expected: Head, role: Role, nextCommit: string): Share | null {
  // A new epoch requires a fresh secret and encryption key in the real system.
  if (s.role !== null || !same(s.document.head, expected) || !nextCommit || s.usedCommitIds.has(nextCommit))
    return null;
  return {
    role,
    usedCommitIds: new Set([...s.usedCommitIds, nextCommit]),
    document: {
      ...s.document,
      head: { ...expected, epoch: expected.epoch + 1, revision: expected.revision + 1, commitId: nextCommit },
    },
  };
}
