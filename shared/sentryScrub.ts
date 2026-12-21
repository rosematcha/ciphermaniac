/**
 * Visitor data scrubbing for Sentry events, shared by the browser and Pages Functions.
 *
 * `sendDefaultPii` stays off on both sides; this is the backstop for what slips
 * into messages, URLs and breadcrumbs anyway. Emails, bearer tokens, and the values
 * of identity, auth, and token query parameters or JSON fields become `[Filtered]`.
 * @module shared/sentryScrub
 */

const FILTERED = '[Filtered]';
const EMAIL = /[\w.+-]+(?:@|%40)[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi;
const BEARER = /\bBearer\s+[\w.~+/-]+=*/gi;
// Clerk's user and session IDs, which sit in the paths of its API calls.
const CLERK_ID = /\b(?:user|sess)_[a-z0-9]{10,}/gi;
// A failed JSON.parse quotes the text it choked on, which can be a sign-in provider's reply.
const JSON_EXCERPT = /(Unexpected token )(?:[^"\\]|\\.)*?( is not valid JSON)/g;
// Safari's wording of the same.
const SAFARI_JSON_EXCERPT = /(JSON Parse error: )(?:[^"\\]|\\.)*/g;
// Live standings address a seat by the player's name and country.
const SEAT_PATH = /(\/player\/)[^/?#\s"\\]+/gi;
// Query parameters can be named anything, so their list is broad; a query string
// stored on its own starts right after a quote. JSON field names stay narrow:
// `name` or `code` also label the SDK and its contexts. Values stop before a
// backslash so an escaped quote stays intact.
const SENSITIVE_PARAM =
  /([?&"](?:[\w-]*token|code|state|secret|password|passcode|auth[\w-]*|session[\w-]*|key|q|email|name|handle|ticket|player|birth|near|lat|lon|from|next)=)[^&#\s"\\]*/gi;
const SENSITIVE_FIELD =
  /("(?:[\w-]*token|secret|password|passcode|authorization|[\w-]*cookie|email|handle|(?:first|last|full|display|user)_?name|birth_?date)":)"(?:[^"\\]|\\.)*"/gi;

/**
 * Masks visitor data anywhere in an event.
 * @param event Any JSON-serializable Sentry event.
 * @returns A scrubbed copy.
 */
export function scrubEvent<T>(event: T): T {
  const text = JSON.stringify(event)
    .replace(EMAIL, FILTERED)
    .replace(BEARER, FILTERED)
    .replace(CLERK_ID, FILTERED)
    .replace(JSON_EXCERPT, `$1${FILTERED}$2`)
    .replace(SAFARI_JSON_EXCERPT, `$1${FILTERED}`)
    .replace(SEAT_PATH, `$1${FILTERED}`)
    .replace(SENSITIVE_PARAM, `$1${FILTERED}`)
    .replace(SENSITIVE_FIELD, `$1"${FILTERED}"`);
  return JSON.parse(text) as T;
}
