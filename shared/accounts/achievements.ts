// Copied from ciphermaniac-events shared/accounts/achievements.ts at 4daa14fc613b4da5117d1b59a2d4638c743e79bf; only the badge a new account is granted.
/**
 * Achievements: the badges a public profile shows. Counted ones come from
 * what the account did on the site and are read fresh with its History, so
 * an event deleted or wiped takes its count with it. Granted ones are rows in
 * `account_badges`, frozen as they were granted: the developer and
 * contributors by hand, and Beta tester or Early adopter as an account is
 * made (see launchBadge).
 */

/**
 * Whether the site has publicly launched. Before it, every new account tests
 * the beta; after it, the first EARLY_LIMIT new accounts adopted early. An
 * account holds one of the two at most.
 */
export const LAUNCHED = true;

/** How many accounts made after launch are Early adopters. */
export const EARLY_LIMIT = 100;

/** The badge a new account is granted as it is made. */
export const launchBadge = (launched: boolean = LAUNCHED): 'beta' | 'early' => (launched ? 'early' : 'beta');
