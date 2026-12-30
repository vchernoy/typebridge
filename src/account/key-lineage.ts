/**
 * Master key ids across rotations (#447). Replacing the master key gives it a new id, but this
 * browser keeps its links and seen revisions per account, so they are stored under the account's
 * first key id, which every later id starts with.
 */

/** 16 random bytes as unpadded base64url (22 characters). */
export const randomId = (): string => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A key id made by rotation: the account's first key id, `r`, and a random part. */
const ROTATED = /^(mk_[A-Za-z0-9_-]{22})r[A-Za-z0-9_-]{22}$/;

/**
 * What stays the same for an account across master key rotations (#447): its first key id. This
 * browser keeps its links and seen revisions under it, so a rotation loses neither.
 */
export function keyLineage(keyId: string): string {
  return ROTATED.exec(keyId)?.[1] ?? keyId;
}

/** The id for the master key that replaces `keyId`. */
export function rotatedKeyId(keyId: string): string {
  return `${keyLineage(keyId)}r${randomId()}`;
}
