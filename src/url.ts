import { XgifError, errorMessage } from './errors.ts';

export interface TweetRef {
  /** Numeric status id, as a string. */
  id: string;
  /** Handle from the URL, when present (not required by the metadata providers). */
  username?: string;
}

/**
 * Hosts whose post links we accept. Mirrors of X (fxtwitter, vxtwitter, …)
 * are accepted too because people often paste whatever their browser shows.
 * The leading "www." / "mobile." / "m." is stripped before checking.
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

const SHORT_HOSTS = new Set(['t.co']);

const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function normalizeHost(hostname: string): string {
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
export function parseTweetUrl(raw: string): TweetRef | null {
  if (typeof raw !== 'string') return null;
  let input = raw.trim();
  if (!input) return null;

  if (/^\d{1,25}$/.test(input)) return { id: input };

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = `https://${input}`;

  let url: URL;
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

export function isShortLink(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/t\.co\//i.test(trimmed)) return false;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return SHORT_HOSTS.has(normalizeHost(url.hostname));
  } catch {
    return false;
  }
}

export interface ResolveOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Like parseTweetUrl, but also follows t.co short links (which is what the
 * "Share → Copy link" button gives you on X). Only t.co links are resolved;
 * anything else must already look like a post link.
 */
export async function resolveTweetRef(
  raw: string,
  opts: ResolveOptions = {},
): Promise<TweetRef> {
  const direct = parseTweetUrl(raw);
  if (direct) return direct;

  if (!isShortLink(raw)) {
    throw new XgifError(
      'INVALID_URL',
      'That does not look like a link to a post on X.',
      'Expected something like https://x.com/user/status/1234567890 (t.co short links also work).',
    );
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const href = /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`;

  let finalUrl = '';
  try {
    const res = await fetchImpl(href, {
      redirect: 'follow',
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    finalUrl = res.url;
    // We only need the redirect target; don't download X's HTML page.
    await res.body?.cancel().catch(() => {});
  } catch (err) {
    throw new XgifError('UPSTREAM', 'Could not resolve the t.co short link.', errorMessage(err));
  }

  const resolved = parseTweetUrl(finalUrl);
  if (resolved) return resolved;

  throw new XgifError(
    'INVALID_URL',
    'The short link did not point to a post on X.',
    finalUrl ? `It resolved to: ${finalUrl}` : undefined,
  );
}
