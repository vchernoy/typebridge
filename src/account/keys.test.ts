import { describe, expect, it } from 'vitest';
import {
  generateKey, generateRecoveryCode, normalizeRecoveryCode, openDocument, sealDocument, unwrapDocumentKey, unwrapMasterKey,
  wrapDocumentKey, wrapMasterKey, WrongKeyError, PASSPHRASE_ITERATIONS,
} from './keys';

const raw = async (key: CryptoKey) => new Uint8Array(await crypto.subtle.exportKey('raw', key));
const prf = (fill: number) => new Uint8Array(32).fill(fill);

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
    const master = await generateKey();
    const code = generateRecoveryCode();
    const byCode = await wrapMasterKey(master, 'recovery-code', code);
    const byPasskey = await wrapMasterKey(master, 'passkey-prf', prf(7));
    expect(await raw(await unwrapMasterKey(byCode, code.toLowerCase()))).toEqual(await raw(master));
    expect(await raw(await unwrapMasterKey(byPasskey, prf(7)))).toEqual(await raw(master));
    await expect(unwrapMasterKey(byCode, generateRecoveryCode())).rejects.toBeInstanceOf(WrongKeyError);
    await expect(unwrapMasterKey(byPasskey, prf(8))).rejects.toBeInstanceOf(WrongKeyError);
    // The wrapped form never contains the key or the secret.
    const stored = JSON.stringify([byCode, byPasskey]);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(btoa(String.fromCharCode(...await raw(master))).slice(0, 20));
    // A wrapped key made for one method does not open as another.
    await expect(unwrapMasterKey({ ...byPasskey, method: 'recovery-code' }, code)).rejects.toBeInstanceOf(WrongKeyError);
  });

  it('derives passphrase keys with PBKDF2 and rejects weak parameters', async () => {
    const master = await generateKey();
    const wrapped = await wrapMasterKey(master, 'passphrase', 'correct horse battery staple');
    expect(wrapped.iterations).toBe(PASSPHRASE_ITERATIONS);
    expect(await raw(await unwrapMasterKey(wrapped, 'correct horse battery staple'))).toEqual(await raw(master));
    await expect(unwrapMasterKey(wrapped, 'correct horse battery stapler')).rejects.toBeInstanceOf(WrongKeyError);
    await expect(unwrapMasterKey({ ...wrapped, iterations: 1000 }, 'correct horse battery staple')).rejects.toThrow('Unsupported key parameters');
    // A server that asks for billions of iterations would freeze the tab: refused before deriving.
    await expect(unwrapMasterKey({ ...wrapped, iterations: 2_000_000_000 }, 'correct horse battery staple')).rejects.toThrow('Unsupported key parameters');
    await expect(wrapMasterKey(master, 'passphrase', 'short')).rejects.toThrow('at least 12');
    await expect(wrapMasterKey(master, 'passkey-prf', new Uint8Array(16))).rejects.toThrow('at least 32 bytes');
  }, 20_000);

  it('encrypts documents with their own key, bound to id and revision', async () => {
    const master = await generateKey();
    const dk = await generateKey();
    const wrappedDk = await wrapDocumentKey(master, dk, 'doc-1');
    const reopened = await unwrapDocumentKey(master, wrappedDk, 'doc-1');
    // An unwrapped document key only decrypts: script on the page cannot export it.
    expect(reopened.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', reopened)).rejects.toBeTruthy();
    await expect(unwrapDocumentKey(master, wrappedDk, 'doc-2')).rejects.toBeInstanceOf(WrongKeyError);
    await expect(unwrapDocumentKey(await generateKey(), wrappedDk, 'doc-1')).rejects.toBeInstanceOf(WrongKeyError);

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
