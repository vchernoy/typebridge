import { describe, expect, it } from 'vitest';
import {
  createMasterKey, generateKey, generateRecoveryCode, normalizeRecoveryCode, openDocument, openMasterKeyCopy, sealDocument, unwrapDocumentKey,
  unwrapMasterKey, wrapDocumentKey, WrongKeyError, PASSPHRASE_ITERATIONS,
} from './keys';

const prf = (fill: number) => new Uint8Array(32).fill(fill);

/** Whether two keys are the same key, shown by one decrypting what the other encrypted. */
async function sameKey(a: CryptoKey, b: CryptoKey): Promise<boolean> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, a, new Uint8Array([1, 2, 3]));
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv }, b, ct).then(() => true, () => false);
}

async function expectNotExtractable(key: CryptoKey): Promise<void> {
  expect(key.extractable).toBe(false);
  await expect(crypto.subtle.exportKey('raw', key)).rejects.toBeTruthy();
}

/** A master key wrapped for `method` as well as for its recovery code. */
async function wrappedFor(method: 'passkey-prf' | 'passphrase', secret: string | Uint8Array) {
  const code = generateRecoveryCode();
  const { masterKey, recovery } = await createMasterKey(code);
  const copy = await openMasterKeyCopy(recovery, code);
  try {
    return { code, masterKey, recovery, wrapped: await copy.wrap(method, secret) };
  } finally {
    copy.drop();
  }
}

describe('account keys (#435)', () => {
  it('makes recovery codes of 160 random bits that survive retyping', () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(generateRecoveryCode()).not.toBe(code);
    expect(normalizeRecoveryCode(` ${code.toLowerCase().replace(/-/g, ' ')} `)).toBe(code.replace(/-/g, ''));
    expect(normalizeRecoveryCode('O'.repeat(16) + 'I'.repeat(8) + 'l'.repeat(8))).toBe('0'.repeat(16) + '1'.repeat(16));
    expect(() => normalizeRecoveryCode('too short')).toThrow(WrongKeyError);
  });

  it('unwraps the master key with each unlock method and refuses the wrong secret', async () => {
    const { code, masterKey, recovery: byCode, wrapped: byPasskey } = await wrappedFor('passkey-prf', prf(7));
    expect(await sameKey(masterKey, await unwrapMasterKey(byCode, code.toLowerCase()))).toBe(true);
    expect(await sameKey(masterKey, await unwrapMasterKey(byPasskey, prf(7)))).toBe(true);
    await expect(unwrapMasterKey(byCode, generateRecoveryCode())).rejects.toBeInstanceOf(WrongKeyError);
    await expect(unwrapMasterKey(byPasskey, prf(8))).rejects.toBeInstanceOf(WrongKeyError);
    // The wrapped form never contains the secret.
    expect(JSON.stringify([byCode, byPasskey])).not.toContain(code);
    // A wrapped key made for one method does not open as another.
    await expect(unwrapMasterKey({ ...byPasskey, method: 'recovery-code' }, code)).rejects.toBeInstanceOf(WrongKeyError);
  });

  it('never gives the page an exportable master key (#448)', async () => {
    const code = generateRecoveryCode();
    const { masterKey, recovery } = await createMasterKey(code);
    await expectNotExtractable(masterKey);
    await expectNotExtractable(await unwrapMasterKey(recovery, code));
  });

  it('wraps a short-lived copy for another method only when it is the same key (#448)', async () => {
    const code = generateRecoveryCode();
    const { masterKey, recovery } = await createMasterKey(code);
    const other = await createMasterKey(code);
    // The right code, but a wrapper of another key: refused, so a swapped wrapper adds nothing.
    await expect(openMasterKeyCopy(other.recovery, code, masterKey)).rejects.toBeInstanceOf(WrongKeyError);
    await expect(openMasterKeyCopy(recovery, generateRecoveryCode(), masterKey)).rejects.toBeInstanceOf(WrongKeyError);
    const copy = await openMasterKeyCopy(recovery, code, masterKey);
    const byPasskey = await copy.wrap('passkey-prf', prf(3));
    copy.drop();
    await expect(copy.wrap('passkey-prf', prf(4))).rejects.toThrow('dropped');
    expect(await sameKey(masterKey, await unwrapMasterKey(byPasskey, prf(3)))).toBe(true);
  });

  it('wraps the real key even when the copy is dropped while a wrap is under way (#448)', async () => {
    const code = generateRecoveryCode();
    const { masterKey, recovery } = await createMasterKey(code);
    const copy = await openMasterKeyCopy(recovery, code, masterKey);
    const wrapping = copy.wrap('passkey-prf', prf(5));
    copy.drop(); // While the wrapping key is still being derived.
    expect(await sameKey(masterKey, await unwrapMasterKey(await wrapping, prf(5)))).toBe(true);
    // An all-zero key is not what it wrapped.
    const zero = await crypto.subtle.importKey('raw', new Uint8Array(32), 'AES-GCM', false, ['encrypt', 'decrypt']);
    expect(await sameKey(zero, await unwrapMasterKey(await wrapping, prf(5)))).toBe(false);
  });

  it('derives passphrase keys with PBKDF2 and rejects weak parameters', async () => {
    const { masterKey, recovery, code, wrapped } = await wrappedFor('passphrase', 'correct horse battery staple');
    expect(wrapped.iterations).toBe(PASSPHRASE_ITERATIONS);
    expect(await sameKey(masterKey, await unwrapMasterKey(wrapped, 'correct horse battery staple'))).toBe(true);
    await expect(unwrapMasterKey(wrapped, 'correct horse battery stapler')).rejects.toBeInstanceOf(WrongKeyError);
    await expect(unwrapMasterKey({ ...wrapped, iterations: 1000 }, 'correct horse battery staple')).rejects.toThrow('Unsupported key parameters');
    // A server that asks for billions of iterations would freeze the tab: refused before deriving.
    await expect(unwrapMasterKey({ ...wrapped, iterations: 2_000_000_000 }, 'correct horse battery staple')).rejects.toThrow('Unsupported key parameters');
    const copy = await openMasterKeyCopy(recovery, code);
    await expect(copy.wrap('passphrase', 'short')).rejects.toThrow('at least 12');
    await expect(copy.wrap('passkey-prf', new Uint8Array(16))).rejects.toThrow('at least 32 bytes');
    copy.drop();
  }, 20_000);

  it('encrypts documents with their own key, bound to id and revision', async () => {
    const { masterKey: master } = await createMasterKey(generateRecoveryCode());
    const dk = await generateKey();
    const wrappedDk = await wrapDocumentKey(master, dk, 'doc-1');
    const reopened = await unwrapDocumentKey(master, wrappedDk, 'doc-1');
    // An unwrapped document key only decrypts: script on the page cannot export it.
    expect(reopened.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', reopened)).rejects.toBeTruthy();
    await expect(unwrapDocumentKey(master, wrappedDk, 'doc-2')).rejects.toBeInstanceOf(WrongKeyError);
    await expect(unwrapDocumentKey((await createMasterKey(generateRecoveryCode())).masterKey, wrappedDk, 'doc-1')).rejects.toBeInstanceOf(WrongKeyError);

    const value = { title: 'Заметка', text: 'Секретный текст 🙂', format: 'markdown' };
    const sealed = await sealDocument(dk, 'doc-1', 3, 'content', value);
    expect(JSON.stringify(sealed)).not.toContain('Заметка');
    expect(await openDocument(reopened, 'doc-1', 3, 'content', sealed)).toEqual(value);
    // The server cannot relabel a ciphertext as another revision or another document's.
    await expect(openDocument(reopened, 'doc-1', 2, 'content', sealed)).rejects.toBeInstanceOf(WrongKeyError);
    await expect(openDocument(reopened, 'doc-2', 3, 'content', sealed)).rejects.toBeInstanceOf(WrongKeyError);
    // Nor pass the content off as the title.
    await expect(openDocument(reopened, 'doc-1', 3, 'title', sealed)).rejects.toBeInstanceOf(WrongKeyError);
    // Change the first six ciphertext bits; replacing a random suffix can be a no-op.
    const tampered = { ...sealed, ct: (sealed.ct.startsWith('A') ? 'B' : 'A') + sealed.ct.slice(1) };
    await expect(openDocument(reopened, 'doc-1', 3, 'content', tampered)).rejects.toBeInstanceOf(WrongKeyError);
  });
});
