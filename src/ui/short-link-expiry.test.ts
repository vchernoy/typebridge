import { expect, it } from 'vitest';
import { FREE_EXPIRY_DAYS } from '../editor/short-link';
import { expiryChoices, isFree } from './short-link-expiry';

it('offers the free expiries, then each longer one once', () => {
  expect(expiryChoices('', [])).toEqual([...FREE_EXPIRY_DAYS]);
  expect(expiryChoices('', [FREE_EXPIRY_DAYS[0], 365, 'never'])).toEqual([...FREE_EXPIRY_DAYS, 365, 'never']);
  expect(expiryChoices('owner', [365, 'never'])).toEqual([...FREE_EXPIRY_DAYS, 'never', 365]);
});

it('knows which expiries need an owner key or an account', () => {
  expect(FREE_EXPIRY_DAYS.every(isFree)).toBe(true);
  expect(isFree(365)).toBe(false);
  expect(isFree('never')).toBe(false);
});
