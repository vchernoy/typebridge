/**
 * Share → Short link → Expires in: the free expiries, and the longer ones that the owner key or the
 * signed-in account's plan adds.
 */
import { DEFAULT_EXPIRY_DAYS, FREE_EXPIRY_DAYS, readOwnerKey, type ShortExpiry } from '../editor/short-link';

export const isFree = (choice: ShortExpiry): boolean => (FREE_EXPIRY_DAYS as readonly ShortExpiry[]).includes(choice);

/** Expiries to offer: the free ones first, then each longer one once. */
export function expiryChoices(ownerKey: string, accountChoices: ShortExpiry[]): ShortExpiry[] {
  const extra = [...(ownerKey ? ['never' as const] : []), ...accountChoices].filter((choice) => !isFree(choice));
  return [...FREE_EXPIRY_DAYS, ...new Set(extra)];
}

export type ShortLinkExpiry = {
  label: HTMLLabelElement;
  select: HTMLSelectElement;
  /** Lists the choices again, for the owner key as it is now; the chosen one stays if it is still offered. */
  refresh: () => void;
  setAccountChoices: (choices: ShortExpiry[]) => void;
  chosen: () => ShortExpiry;
};

export function createShortLinkExpiry(): ShortLinkExpiry {
  const expiryLabel = document.createElement('label');
  expiryLabel.htmlFor = 'share-short-expiry';
  expiryLabel.textContent = 'Expires in';
  const expiry = document.createElement('select');
  expiry.id = 'share-short-expiry';
  // Expiries beyond the free ones: from the owner key, or from the signed-in account's plan.
  let accountChoices: ShortExpiry[] = [];
  const fillExpiry = (): void => {
    const previous = expiry.value;
    expiry.replaceChildren();
    const choices = expiryChoices(readOwnerKey(), accountChoices);
    for (const choice of choices) {
      const option = document.createElement('option');
      option.value = String(choice);
      option.textContent = choice === 'never' ? 'Never' : choice === 1 ? '1 day' : `${choice} days`;
      expiry.append(option);
    }
    expiry.value = choices.map(String).includes(previous) ? previous : String(DEFAULT_EXPIRY_DAYS);
  };
  fillExpiry();

  return {
    label: expiryLabel,
    select: expiry,
    refresh: fillExpiry,
    setAccountChoices: (choices) => {
      accountChoices = choices;
      fillExpiry();
    },
    chosen: () => (expiry.value === 'never' ? 'never' : Number(expiry.value)),
  };
}
