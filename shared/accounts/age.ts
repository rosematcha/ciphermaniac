// Copied from ciphermaniac-events shared/accounts/age.ts at 4daa14fc613b4da5117d1b59a2d4638c743e79bf; only the account age check.
/**
 * Age rules. An account is for someone 16 or older, checked against a full
 * birth date once, before the account exists, and only the year is kept.
 */

export const ACCOUNT_AGE = 16;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A YYYY-MM-DD birth date as its parts, or null when it is no real date. */
function partsOf(value: string): { year: number; month: number; day: number } | null {
  const match = ISO_DATE_RE.exec(value.trim());
  if (!match) {
    return null;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real ? { year, month, day } : null;
}

/** The year of a YYYY-MM-DD birth date that is a real day in the past, or null. */
export function birthYearOfDate(value: string, now: Date): number | null {
  const parts = partsOf(value);
  if (!parts || Date.UTC(parts.year, parts.month - 1, parts.day) > now.getTime() || parts.year < 1900) {
    return null;
  }
  return parts.year;
}

/** Whether someone born on `value` (YYYY-MM-DD) is old enough for an account on `now`'s UTC date. */
export function oldEnoughForAccount(value: string, now: Date): boolean {
  const parts = partsOf(value);
  if (!parts || birthYearOfDate(value, now) === null) {
    return false;
  }
  const birthday = Date.UTC(parts.year + ACCOUNT_AGE, parts.month - 1, parts.day);
  return birthday <= Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}
