import { getBool, getPasswordPolicy } from './systemConfig.service';

export type PasswordChangeReason = 'reset' | 'expired';

/**
 * Why this user must choose a new login password before using the system, or null.
 *
 *  - 'reset':   an administrator set a temporary password (mustChangePassword).
 *  - 'expired': System Configuration → Password expiry has passed since the password was
 *               last changed (or, never changed, since the account was created). 0 days
 *               means passwords never expire. Not applied while sign-in uses Active
 *               Directory: the directory owns those passwords and their expiry.
 *
 * The setting used to be read and then ignored, so no password ever expired.
 */
export async function passwordChangeReason(
  user: { mustChangePassword: boolean; passwordChangedAt: Date | null; createdAt: Date },
  now = new Date(),
): Promise<PasswordChangeReason | null> {
  if (user.mustChangePassword) return 'reset';
  const { expiryDays } = await getPasswordPolicy();
  if (expiryDays <= 0 || (await getBool('ldap.enabled'))) return null;
  const since = user.passwordChangedAt ?? user.createdAt;
  return now.getTime() - since.getTime() > expiryDays * 86_400_000 ? 'expired' : null;
}
