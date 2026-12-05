/**
 * Plans (#435): what a signed-in user may do beyond the free limits. For now there are two:
 * the owner (user ids in ACCOUNT_UNLIMITED_USERS) and everyone else. Paid plans later change only
 * where the plan comes from, not the routes that ask for it.
 */
import type { AccountConfig } from './account-api';

export type Plan = 'free' | 'owner';

export function planFor(userId: string, account: Pick<AccountConfig, 'unlimitedUsers'> | undefined): Plan {
  return account?.unlimitedUsers.includes(userId) ? 'owner' : 'free';
}

/** The short-link expiries a plan may choose, in days, or 'never'. */
export function shortLinkExpiries(plan: Plan, freeExpiryDays: number[]): (number | 'never')[] {
  return plan === 'owner' ? [...freeExpiryDays, 'never'] : [...freeExpiryDays];
}
