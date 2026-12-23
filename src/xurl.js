import { XgifError } from './errors.js';

/**
 * Hosts whose post links we accept. Mirrors of X (fxtwitter, vxtwitter, …)
 * are accepted too because people often paste whatever their browser shows.
 * A leading "www." / "mobile." / "m." is stripped before checking.
 */
const ACCEPTED_HOSTS = new Set([
  'x.com',
  'twitter.com',
  'fxtwitter.com',
  'vxtwitter.com',
  'fixupx.com',
  'fixvx.com',
  'twittpr.com',
]);

function normalizeHost(hostname) {
  return hostname.toLowerCase().replace(/^(?:www|mobile|m)\./, '');
}

/**
 * Parse a post link (or a bare numeric status id) into { id, username }.
 * Returns null when the input is not a recognizable post link.
 *
 * Accepted shapes:
 *   https://x.com/user/status/123
 *   https://twitter.com/i/web/status/123?s=20
 *   https://mobile.x.com/user/status/123
 *   https://fxtwitter.com/user/status/123
 *   x.com/user/status/123          (scheme optional)
 *   1234567890123456789             (bare id)
 */
export function parseTweetUrl(raw) {
  if (typeof raw !== 'string') return null;
  let input = raw.trim();
  if (!input) return null;

  if (/^\d{1,25}$/.test(input)) return { id: input };

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = `https://${input}`;

  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const host = normalizeHost(url.hostname);
  if (!ACCEPTED_HOSTS.has(host)) return null;

  // /<user>/status/<id>, /i/status/<id>, /i/web/status/<id>, /status/<id>
  const match = url.pathname.match(
    /^\/(?:([A-Za-z0-9_]{1,15})\/)?(?:i\/web\/|i\/)?status(?:es)?\/(\d{1,25})(?:\/|$)/i,
  );
  if (!match) return null;

  const handle = match[1];
  const username = handle && handle.toLowerCase() !== 'i' ? handle : undefined;
  return { id: match[2], username };
}

/** True when the input is a t.co short link (which the browser cannot expand — CORS). */
export function isTcoLink(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!/t\.co\//i.test(trimmed)) return false;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return normalizeHost(url.hostname) === 't.co';
  } catch {
    return false;
  }
}

export const URL_HINT =
  'Expected something like https://x.com/user/status/1234567890.';

export const TCO_HINT =
  "t.co short links can't be expanded inside the browser — open the link first, then copy the x.com/…/status/… address from the address bar.";

/** Parse a user-supplied link or throw a friendly INVALID_URL error. */
export function parsePostLink(raw) {
  const ref = parseTweetUrl(raw);
  if (ref) return ref;
  if (isTcoLink(raw)) throw new XgifError('INVALID_URL', 'That is a t.co short link.', TCO_HINT);
  throw new XgifError(
    'INVALID_URL',
    'That does not look like a link to a post on X.',
    URL_HINT,
  );
}
