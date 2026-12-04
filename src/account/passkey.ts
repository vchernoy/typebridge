/**
 * Passkey unlock for the account (#435), with the WebAuthn PRF extension: the passkey turns a
 * stored salt into a 32-byte secret that wraps the master key. The secret is computed by the
 * authenticator after the person verifies, and never leaves the browser. The credential id and
 * salt are stored, unsecret, with the wrapped key.
 *
 * A passkey made here belongs to this site's domain. Authenticators and browsers without PRF
 * cannot unlock; then PasskeyUnsupportedError, and the recovery code or passphrase still work.
 */
import { fromBase64Url, toBase64Url } from './keys';

/** This browser, or this passkey, cannot produce the PRF secret. */
export class PasskeyUnsupportedError extends Error {
  constructor() {
    super('This passkey or browser cannot unlock encryption');
    this.name = 'PasskeyUnsupportedError';
  }
}

/** The person cancelled, or the browser refused the passkey request. */
export class PasskeyCancelledError extends Error {
  constructor() {
    super('The passkey request did not finish');
    this.name = 'PasskeyCancelledError';
  }
}

export interface NewPasskey {
  credential: string;
  prfSalt: string;
  secret: Uint8Array;
}

/** What the account needs from passkeys; tests outside a browser supply their own. */
export interface PasskeyProvider {
  supported(): boolean;
  create(): Promise<NewPasskey>;
  secret(credential: string, prfSalt: string): Promise<Uint8Array>;
}

type PrfResults = { enabled?: boolean; results?: { first?: BufferSource } };

function prfOutput(credential: PublicKeyCredential | null): { enabled?: boolean; first?: Uint8Array } {
  const prf = (credential?.getClientExtensionResults() as { prf?: PrfResults } | undefined)?.prf;
  const first = prf?.results?.first;
  return { enabled: prf?.enabled, first: first ? new Uint8Array(ArrayBuffer.isView(first) ? first.buffer.slice(first.byteOffset, first.byteOffset + first.byteLength) : first) : undefined };
}

async function ask<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError')) throw new PasskeyCancelledError();
    if (error instanceof DOMException && (error.name === 'NotSupportedError' || error.name === 'SecurityError')) throw new PasskeyUnsupportedError();
    throw error;
  }
}

const challenge = () => crypto.getRandomValues(new Uint8Array(32));

export const browserPasskeys: PasskeyProvider = {
  supported: () => typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function' && !!navigator.credentials,

  async secret(credential, prfSalt) {
    const assertion = await ask(() =>
      navigator.credentials.get({
        publicKey: {
          challenge: challenge(),
          allowCredentials: [{ type: 'public-key', id: fromBase64Url(credential) }],
          userVerification: 'required',
          extensions: { prf: { eval: { first: fromBase64Url(prfSalt) } } } as AuthenticationExtensionsClientInputs,
        },
      }),
    );
    const { first } = prfOutput(assertion as PublicKeyCredential | null);
    if (!first || first.length < 32) throw new PasskeyUnsupportedError();
    return first;
  },

  async create() {
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const created = (await ask(() =>
      navigator.credentials.create({
        publicKey: {
          rp: { name: 'TypeBridge' },
          // Not the account's id: the passkey only needs a handle of its own.
          user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'TypeBridge encryption', displayName: 'TypeBridge encryption' },
          challenge: challenge(),
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
          extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
        },
      }),
    )) as PublicKeyCredential | null;
    if (!created) throw new PasskeyCancelledError();
    const credential = toBase64Url(new Uint8Array(created.rawId));
    const prfSalt = toBase64Url(salt);
    const output = prfOutput(created);
    if (output.first && output.first.length >= 32) return { credential, prfSalt, secret: output.first };
    if (output.enabled === false) throw new PasskeyUnsupportedError();
    // Many authenticators enable PRF at creation but evaluate it only when the passkey is used.
    return { credential, prfSalt, secret: await this.secret(credential, prfSalt) };
  },
};
