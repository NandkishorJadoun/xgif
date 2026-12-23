import { XgifError, errorMessage } from './errors.ts';
import type { TweetRef } from './url.ts';

const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface MediaVariant {
  url: string;
  bitrate: number;
}

export interface GifMedia {
  /** Media id (useful for de-duplication). */
  id?: string;
  /** The best MP4 URL for this GIF. X serves GIFs as silent looping MP4s. */
  url: string;
  width?: number;
  height?: number;
  thumbnailUrl?: string;
  /** All MP4 candidates, best first. */
  variants: MediaVariant[];
}

export interface TweetInfo {
  id: string;
  url: string;
  screenName?: string;
  authorName?: string;
  text?: string;
  createdAt?: string;
  /** Native GIFs attached to the post, in order. */
  gifs: GifMedia[];
  /** Types of other media attached to the post ('photo', 'video', …). */
  otherMedia: string[];
  /** Which metadata provider answered. */
  source: string;
}

export class ProviderError extends Error {
  readonly kind: 'not_found' | 'unavailable' | 'upstream';

  constructor(kind: ProviderError['kind'], message: string) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
  }
}

export interface Provider {
  name: string;
  fetch(id: string, username: string | undefined, fetchImpl: typeof fetch, timeoutMs: number): Promise<TweetInfo>;
}

async function getJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 15_000,
): Promise<{ status: number; data: any }> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new ProviderError('upstream', `request failed (${errorMessage(err)})`);
  }
  let data: any = null;
  const text = await res.text().catch(() => '');
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { status: res.status, data };
}

function isMp4(candidate: any): boolean {
  if (!candidate || typeof candidate.url !== 'string') return false;
  const container = String(candidate.container ?? candidate.content_type ?? '').toLowerCase();
  if (container.includes('mpegurl') || /\.m3u8(\?|$)/i.test(candidate.url)) return false;
  if (container === 'mp4' || container === 'video/mp4') return true;
  return /\.mp4(\?|$)/i.test(candidate.url);
}

/**
 * Pick the highest-bitrate MP4 among the variants/formats of a media object.
 * Throws when the media has no downloadable MP4 (e.g. only an HLS playlist).
 */
function pickMp4(media: any, label: string): { url: string; variants: MediaVariant[] } {
  const raw: any[] = [...(media.formats ?? []), ...(media.variants ?? [])];
  const byUrl = new Map<string, number>();
  for (const candidate of raw) {
    if (!isMp4(candidate)) continue;
    const bitrate = Number(candidate.bitrate) || 0;
    byUrl.set(candidate.url, Math.max(byUrl.get(candidate.url) ?? 0, bitrate));
  }
  if (!byUrl.size && typeof media.url === 'string' && isMp4(media)) {
    byUrl.set(media.url, 0);
  }
  const variants = [...byUrl.entries()]
    .map(([url, bitrate]) => ({ url, bitrate }))
    .sort((a, b) => b.bitrate - a.bitrate);
  if (!variants.length) {
    throw new ProviderError('unavailable', `${label} has no MP4 variant (probably an HLS-only video)`);
  }
  return { url: variants[0].url, variants };
}

function normalizeStatusUrl(id: string, screenName?: string): string {
  return screenName ? `https://x.com/${screenName}/status/${id}` : `https://x.com/i/status/${id}`;
}

/**
 * Primary provider: FxTwitter's public JSON API.
 * Docs: https://github.com/FixTweet/FxTwitter — free, no key, no X API.
 */
const fxtwitter: Provider = {
  name: 'fxtwitter',
  async fetch(id, _username, fetchImpl, timeoutMs) {
    const { status, data } = await getJson(
      fetchImpl,
      `https://api.fxtwitter.com/i/status/${id}`,
      {},
      timeoutMs,
    );
    if (status === 404 || data?.code === 404) {
      throw new ProviderError('not_found', 'post not found');
    }
    if (status < 200 || status >= 300) {
      throw new ProviderError('upstream', `HTTP ${status}${data?.message ? ` (${data.message})` : ''}`);
    }
    const tweet = data?.tweet;
    if (!tweet || typeof tweet !== 'object') {
      throw new ProviderError('upstream', 'response did not contain a post');
    }

    const media: any[] = Array.isArray(tweet.media?.all) ? tweet.media.all : [];
    const gifs: GifMedia[] = [];
    const otherMedia = new Set<string>();
    for (const m of media) {
      const type = String(m?.type ?? '').toLowerCase();
      if (type === 'gif' || type === 'animated_gif') {
        try {
          const best = pickMp4(m, 'GIF');
          gifs.push({
            id: typeof m.id === 'string' ? m.id : undefined,
            url: best.url,
            variants: best.variants,
            width: typeof m.width === 'number' ? m.width : undefined,
            height: typeof m.height === 'number' ? m.height : undefined,
            thumbnailUrl: typeof m.thumbnail_url === 'string' ? m.thumbnail_url : undefined,
          });
        } catch (err) {
          // A GIF without an MP4 is unusable, but don't hide other GIFs.
          otherMedia.add(`unusable-gif (${errorMessage(err)})`);
        }
      } else if (type) {
        otherMedia.add(type);
      }
    }

    return {
      id: String(tweet.id ?? id),
      url: normalizeStatusUrl(String(tweet.id ?? id), tweet.author?.screen_name),
      screenName: tweet.author?.screen_name,
      authorName: tweet.author?.name,
      text: tweet.text || undefined,
      createdAt: tweet.created_at,
      gifs,
      otherMedia: [...otherMedia],
      source: 'fxtwitter',
    };
  },
};

/**
 * Fallback provider: vxTwitter's public JSON API (same idea, different mirror).
 */
const vxtwitter: Provider = {
  name: 'vxtwitter',
  async fetch(id, username, fetchImpl, timeoutMs) {
    const path = username ? `${encodeURIComponent(username)}/status/${id}` : `i/status/${id}`;
    const { status, data } = await getJson(
      fetchImpl,
      `https://api.vxtwitter.com/${path}`,
      {},
      timeoutMs,
    );
    if (status === 404) throw new ProviderError('not_found', 'post not found');
    if (status < 200 || status >= 300 || !data || data.tweetID == null) {
      throw new ProviderError('upstream', `HTTP ${status}`);
    }

    const media: any[] = Array.isArray(data.media_extended) ? data.media_extended : [];
    const gifs: GifMedia[] = [];
    const otherMedia = new Set<string>();
    for (const m of media) {
      const type = String(m?.type ?? '').toLowerCase();
      if (type === 'gif') {
        try {
          const best = pickMp4(m, 'GIF');
          gifs.push({
            url: best.url,
            variants: best.variants,
            width: m.size?.width ?? m.width,
            height: m.size?.height ?? m.height,
            thumbnailUrl: m.thumbnail_url,
          });
        } catch (err) {
          otherMedia.add(`unusable-gif (${errorMessage(err)})`);
        }
      } else if (type) {
        otherMedia.add(type);
      }
    }

    return {
      id: String(data.tweetID),
      url: normalizeStatusUrl(String(data.tweetID), data.user_screen_name),
      screenName: data.user_screen_name,
      authorName: data.user_name,
      text: data.text || undefined,
      createdAt: data.date,
      gifs,
      otherMedia: [...otherMedia],
      source: 'vxtwitter',
    };
  },
};

/**
 * Last-resort provider: X's own public embed/syndication endpoint, the same
 * one used by embedded tweets on blogs. No key or login, but it is rate
 * limited and blocked on some networks, so it is tried last.
 */
const syndication: Provider = {
  name: 'syndication',
  async fetch(id, _username, fetchImpl, timeoutMs) {
    // Token used by Twitter's own embed widget.
    const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
    const { status, data } = await getJson(
      fetchImpl,
      `https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${token}`,
      { Origin: 'https://platform.twitter.com', Referer: 'https://platform.twitter.com/' },
      timeoutMs,
    );
    if (status === 404) throw new ProviderError('not_found', 'post not found');
    if (status < 200 || status >= 300 || !data || data.error) {
      throw new ProviderError('upstream', `HTTP ${status}`);
    }

    const media: any[] = Array.isArray(data.mediaDetails)
      ? data.mediaDetails
      : Array.isArray(data.extended_entities?.media)
        ? data.extended_entities.media
        : [];
    const gifs: GifMedia[] = [];
    const otherMedia = new Set<string>();
    for (const m of media) {
      const type = String(m?.type ?? '').toLowerCase();
      if (type === 'animated_gif') {
        try {
          const best = pickMp4(
            {
              variants: m.video_info?.variants ?? [],
              url: m.video_info?.variants?.find((v: any) => v?.content_type === 'video/mp4')?.url,
            },
            'GIF',
          );
          gifs.push({
            url: best.url,
            variants: best.variants,
            width: m.original_info?.width,
            height: m.original_info?.height,
            thumbnailUrl: m.media_url_https,
          });
        } catch (err) {
          otherMedia.add(`unusable-gif (${errorMessage(err)})`);
        }
      } else if (type) {
        otherMedia.add(type);
      }
    }

    return {
      id: String(data.id_str ?? id),
      url: normalizeStatusUrl(String(data.id_str ?? id), data.user?.screen_name),
      screenName: data.user?.screen_name,
      authorName: data.user?.name,
      text: data.text || undefined,
      createdAt: data.created_at,
      gifs,
      otherMedia: [...otherMedia],
      source: 'syndication',
    };
  },
};

export const DEFAULT_PROVIDERS: Provider[] = [fxtwitter, vxtwitter, syndication];

export interface FetchTweetOptions {
  username?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  providers?: Provider[];
}

/**
 * Look up a post through the provider chain until one answers.
 * Throws XgifError('NOT_FOUND') or XgifError('UPSTREAM') when none does.
 */
export async function fetchTweet(id: string, opts: FetchTweetOptions = {}): Promise<TweetInfo> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const providers = opts.providers ?? DEFAULT_PROVIDERS;
  const failures: string[] = [];
  let notFound = 0;

  for (const provider of providers) {
    try {
      return await provider.fetch(id, opts.username, fetchImpl, timeoutMs);
    } catch (err) {
      if (err instanceof ProviderError && err.kind === 'not_found') notFound++;
      failures.push(`${provider.name}: ${errorMessage(err)}`);
    }
  }

  // One provider saying "not found" is a strong signal even if the others are
  // unreachable (rate limited, blocked network, …).
  if (notFound > 0) {
    throw new XgifError(
      'NOT_FOUND',
      `Post ${id} was not found. It may have been deleted, made private, or be age-restricted.`,
      failures.join('; '),
    );
  }
  throw new XgifError(
    'UPSTREAM',
    'Could not look up that post on any metadata provider.',
    failures.join('; '),
  );
}

/** Fetch just the tweet metadata for a parsed reference (used by `xgif info`). */
export async function fetchTweetInfo(ref: TweetRef, opts: FetchTweetOptions = {}): Promise<TweetInfo> {
  return fetchTweet(ref.id, { ...opts, username: ref.username });
}
