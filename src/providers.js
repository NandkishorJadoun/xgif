import { XgifError, errorMessage } from './errors.js';

/**
 * Public metadata mirrors used from the browser. Neither needs an API key,
 * a login or an X developer account — which is why this app never touches
 * the pay-per-use X API.
 *
 *   fxtwitter  https://api.fxtwitter.com  (sends Access-Control-Allow-Origin: *)
 *   vxtwitter  https://api.vxtwitter.com  (best-effort fallback)
 *
 * X itself serves each "GIF" as a silent looping MP4 on video.twimg.com;
 * these mirrors only tell us that MP4's URL.
 */
const DEFAULT_TIMEOUT_MS = 15_000;
const JSON_HEADERS = { Accept: 'application/json' };

class ProviderError extends Error {
  /** @param {'not_found' | 'unavailable' | 'upstream'} kind */
  constructor(kind, message) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
  }
}

async function getJson(url, timeoutMs) {
  let res;
  try {
    res = await fetch(url, {
      headers: JSON_HEADERS,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new ProviderError('upstream', `request failed (${errorMessage(err)})`);
  }
  const text = await res.text().catch(() => '');
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { status: res.status, data };
}

function isMp4(candidate) {
  if (!candidate || typeof candidate.url !== 'string') return false;
  const container = String(candidate.container ?? candidate.content_type ?? '').toLowerCase();
  if (container.includes('mpegurl') || /\.m3u8(\?|$)/i.test(candidate.url)) return false;
  if (container === 'mp4' || container === 'video/mp4') return true;
  return /\.mp4(\?|$)/i.test(candidate.url);
}

/**
 * Pick the highest-bitrate MP4 among a media object's variants/formats.
 * Throws when the GIF has no downloadable MP4 (e.g. only an HLS playlist).
 */
function pickMp4(media, label) {
  const candidates = [...(media.formats ?? []), ...(media.variants ?? [])];
  const byUrl = new Map();
  for (const candidate of candidates) {
    if (!isMp4(candidate)) continue;
    const bitrate = Number(candidate.bitrate) || 0;
    byUrl.set(candidate.url, Math.max(byUrl.get(candidate.url) ?? 0, bitrate));
  }
  if (!byUrl.size && typeof media.url === 'string' && isMp4(media)) byUrl.set(media.url, 0);

  const variants = [...byUrl.entries()]
    .map(([url, bitrate]) => ({ url, bitrate }))
    .sort((a, b) => b.bitrate - a.bitrate);
  if (!variants.length) {
    throw new ProviderError('unavailable', `${label} has no MP4 variant`);
  }
  return { url: variants[0].url, variants };
}

function statusUrl(id, screenName) {
  return screenName ? `https://x.com/${screenName}/status/${id}` : `https://x.com/i/status/${id}`;
}

function collectMedia(media, classify) {
  const gifs = [];
  const otherMedia = new Set();
  for (const item of Array.isArray(media) ? media : []) {
    const kind = classify(item);
    if (kind === 'gif') {
      try {
        const best = pickMp4(item, 'GIF');
        gifs.push({
          id: typeof item.id === 'string' ? item.id : undefined,
          url: best.url,
          variants: best.variants,
          width: typeof item.width === 'number' ? item.width : undefined,
          height: typeof item.height === 'number' ? item.height : undefined,
          thumbnailUrl: typeof item.thumbnail_url === 'string' ? item.thumbnail_url : undefined,
        });
      } catch (err) {
        otherMedia.add(`unusable-gif (${errorMessage(err)})`);
      }
    } else if (kind) {
      otherMedia.add(kind);
    }
  }
  return { gifs, otherMedia: [...otherMedia] };
}

/** Turn an FxTwitter `/i/status/<id>` JSON body into our normalized TweetInfo. */
export function extractFxTweet(data, fallbackId) {
  const tweet = data?.tweet;
  if (!tweet || typeof tweet !== 'object') {
    throw new ProviderError('upstream', 'response did not contain a post');
  }
  const { gifs, otherMedia } = collectMedia(tweet.media?.all, (m) => {
    const type = String(m?.type ?? '').toLowerCase();
    return type === 'gif' || type === 'animated_gif' ? 'gif' : type;
  });
  const id = String(tweet.id ?? fallbackId);
  return {
    id,
    url: statusUrl(id, tweet.author?.screen_name),
    screenName: tweet.author?.screen_name,
    authorName: tweet.author?.name,
    text: tweet.text || undefined,
    createdAt: tweet.created_at,
    gifs,
    otherMedia,
    source: 'fxtwitter',
  };
}

/** Turn a vxTwitter `/status/<id>` JSON body into our normalized TweetInfo. */
export function extractVxTweet(data) {
  if (!data || data.tweetID == null) {
    throw new ProviderError('upstream', 'response did not contain a post');
  }
  const { gifs, otherMedia } = collectMedia(data.media_extended, (m) => {
    const type = String(m?.type ?? '').toLowerCase();
    if (type === 'gif') return 'gif';
    return type === 'image' ? 'photo' : type;
  });
  // vxTwitter puts dimensions under `size` for some media; normalize them.
  for (const gif of gifs) {
    const raw = (data.media_extended ?? []).find((m) => m?.type === 'gif' && m.url === gif.url);
    if (raw?.size) {
      gif.width = raw.size.width;
      gif.height = raw.size.height;
    }
  }
  const id = String(data.tweetID);
  return {
    id,
    url: statusUrl(id, data.user_screen_name),
    screenName: data.user_screen_name,
    authorName: data.user_name,
    text: data.text || undefined,
    createdAt: data.date,
    gifs,
    otherMedia,
    source: 'vxtwitter',
  };
}

const fxtwitter = {
  name: 'fxtwitter',
  async fetch(id, _username, timeoutMs) {
    const { status, data } = await getJson(`https://api.fxtwitter.com/i/status/${id}`, timeoutMs);
    if (status === 404 || data?.code === 404) {
      throw new ProviderError('not_found', 'post not found');
    }
    if (status < 200 || status >= 300) {
      throw new ProviderError('upstream', `HTTP ${status}${data?.message ? ` (${data.message})` : ''}`);
    }
    return extractFxTweet(data, id);
  },
};

const vxtwitter = {
  name: 'vxtwitter',
  async fetch(id, username, timeoutMs) {
    const handle = username ? encodeURIComponent(username) : 'i';
    const { status, data } = await getJson(
      `https://api.vxtwitter.com/${handle}/status/${id}`,
      timeoutMs,
    );
    if (status === 404) throw new ProviderError('not_found', 'post not found');
    if (status < 200 || status >= 300) throw new ProviderError('upstream', `HTTP ${status}`);
    return extractVxTweet(data);
  },
};

export const PROVIDERS = [fxtwitter, vxtwitter];

/**
 * Look up a post through the provider chain until one answers.
 * Throws XgifError('NOT_FOUND') when a provider says the post does not exist,
 * or XgifError('UPSTREAM') when every provider is unreachable.
 */
export async function fetchTweet(id, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const failures = [];
  let notFound = 0;

  for (const provider of options.providers ?? PROVIDERS) {
    try {
      return await provider.fetch(id, options.username, timeoutMs);
    } catch (err) {
      if (err instanceof ProviderError && err.kind === 'not_found') notFound++;
      failures.push(`${provider.name}: ${errorMessage(err)}`);
    }
  }

  if (notFound > 0) {
    throw new XgifError(
      'NOT_FOUND',
      `Post ${id} was not found. It may have been deleted, made private, or be age-restricted.`,
      failures.join('; '),
    );
  }
  throw new XgifError(
    'UPSTREAM',
    'Could not look up that post. The metadata service may be blocked or unreachable.',
    failures.join('; '),
  );
}
