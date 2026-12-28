/** Non-secret identity of a particular in-memory unlock. The WeakMap never
 * keeps a discarded Unlocked/master key alive; a stamp contains no key. A
 * fresh unlock of the same account receives a different stamp. */
import type { Unlocked } from './session';

type UnlockStamp = Readonly<{ token: symbol; keyId: string }>;
const stamps = new WeakMap<Unlocked, UnlockStamp>();
export function unlockStamp(key: Unlocked | null | undefined): UnlockStamp | undefined {
  if (!key) return undefined;
  let stamp = stamps.get(key);
  if (!stamp) {
    stamp = Object.freeze({ token: Symbol(), keyId: key.keyId });
    stamps.set(key, stamp);
  }
  return stamp;
}
