import { describe, expect, test } from 'bun:test';
import { XgifError } from '../src/errors.ts';
import {
  DEFAULT_PROVIDERS,
  ProviderError,
  fetchTweet,
  type Provider,
} from '../src/providers.ts';

const gifFixture = await Bun.file(new URL('./fixtures/fxtwitter-gif.json', import.meta.url)).json();
const videoFixture = await Bun.file(new URL('./fixtures/fxtwitter-video.json', import.meta.url)).json();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('fxtwitter provider', () => {
  const fxtwitter = DEFAULT_PROVIDERS[0];

  test('extracts the animated GIF from a post', async () => {
    const fetchImpl = (async () => jsonResponse(gifFixture)) as unknown as typeof fetch;
    const tweet = await fxtwitter.fetch('1696256659889565950', 'BAKKOOONN', fetchImpl, 1000);
    expect(tweet.source).toBe('fxtwitter');
    expect(tweet.id).toBe('1696256659889565950');
    expect(tweet.screenName).toBe('BAKKOOONN');
    expect(tweet.authorName).toBe('BAKOON');
    expect(tweet.url).toBe('https://x.com/BAKKOOONN/status/1696256659889565950');
    expect(tweet.gifs).toHaveLength(1);
    expect(tweet.gifs[0].url).toBe('https://video.twimg.com/tweet_video/F4pQYF1aQAES7Xe.mp4');
    expect(tweet.gifs[0].width).toBe(540);
    expect(tweet.gifs[0].height).toBe(400);
    expect(tweet.otherMedia).toEqual([]);
  });

  test('reports videos as other media, not as GIFs', async () => {
    const fetchImpl = (async () => jsonResponse(videoFixture)) as unknown as typeof fetch;
    const tweet = await fxtwitter.fetch('1437837908011016192', undefined, fetchImpl, 1000);
    expect(tweet.gifs).toEqual([]);
    expect(tweet.otherMedia).toEqual(['video']);
  });

  test('maps a 404 to a not_found ProviderError', async () => {
    const fetchImpl = (async () =>
      jsonResponse({ code: 404, message: 'NOT_FOUND', tweet: null }, 404)) as unknown as typeof fetch;
    const err = await fxtwitter.fetch('1', undefined, fetchImpl, 1000).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.kind).toBe('not_found');
  });

  test('picks the highest-bitrate MP4 and ignores HLS playlists', async () => {
    const body = {
      code: 200,
      message: 'OK',
      tweet: {
        id: '42',
        author: { screen_name: 'someone', name: 'Some One' },
        text: 'two gifs',
        media: {
          all: [
            {
              type: 'gif',
              width: 300,
              height: 200,
              url: 'https://video.twimg.com/tweet_video/low.mp4',
              variants: [
                { url: 'https://video.twimg.com/tweet_video/low.mp4', bitrate: 100 },
                { url: 'https://video.twimg.com/tweet_video/high.mp4', bitrate: 900 },
                { url: 'https://video.twimg.com/tweet_video/playlist.m3u8', bitrate: 5000, content_type: 'application/x-mpegURL' },
              ],
            },
            {
              type: 'gif',
              width: 100,
              height: 100,
              formats: [{ url: 'https://video.twimg.com/tweet_video/second.mp4', container: 'mp4', bitrate: 0 }],
            },
          ],
        },
      },
    };
    const fetchImpl = (async () => jsonResponse(body)) as unknown as typeof fetch;
    const tweet = await fxtwitter.fetch('42', undefined, fetchImpl, 1000);
    expect(tweet.gifs).toHaveLength(2);
    expect(tweet.gifs[0].url).toBe('https://video.twimg.com/tweet_video/high.mp4');
    expect(tweet.gifs[0].variants.map((v) => v.bitrate)).toEqual([900, 100]);
    expect(tweet.gifs[1].url).toBe('https://video.twimg.com/tweet_video/second.mp4');
  });

  test('flags GIFs that only have an HLS playlist as unusable', async () => {
    const body = {
      code: 200,
      message: 'OK',
      tweet: {
        id: '43',
        author: { screen_name: 'someone' },
        media: {
          all: [
            {
              type: 'gif',
              url: 'https://video.twimg.com/tweet_video/playlist.m3u8',
              variants: [{ url: 'https://video.twimg.com/tweet_video/playlist.m3u8', content_type: 'application/x-mpegURL' }],
            },
          ],
        },
      },
    };
    const fetchImpl = (async () => jsonResponse(body)) as unknown as typeof fetch;
    const tweet = await fxtwitter.fetch('43', undefined, fetchImpl, 1000);
    expect(tweet.gifs).toEqual([]);
    expect(tweet.otherMedia[0]).toContain('unusable-gif');
  });

  test('maps network errors to an upstream ProviderError', async () => {
    const fetchImpl = (async () => {
      throw new Error('boom');
    }) as unknown as typeof fetch;
    const err = await fxtwitter.fetch('1', undefined, fetchImpl, 1000).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.kind).toBe('upstream');
  });
});

describe('fetchTweet provider chain', () => {
  const emptyTweet = {
    id: '1',
    url: 'https://x.com/i/status/1',
    gifs: [],
    otherMedia: [],
    source: 'ok',
  };

  test('falls through to the next provider on error', async () => {
    const calls: string[] = [];
    const failing: Provider = {
      name: 'failing',
      async fetch() {
        calls.push('failing');
        throw new ProviderError('upstream', 'HTTP 503');
      },
    };
    const working: Provider = {
      name: 'working',
      async fetch() {
        calls.push('working');
        return { ...emptyTweet, source: 'working' };
      },
    };
    const tweet = await fetchTweet('1', { providers: [failing, working] });
    expect(tweet.source).toBe('working');
    expect(calls).toEqual(['failing', 'working']);
  });

  test('throws NOT_FOUND when every provider says the post does not exist', async () => {
    const make = (name: string): Provider => ({
      name,
      async fetch() {
        throw new ProviderError('not_found', 'post not found');
      },
    });
    const err = await fetchTweet('1', { providers: [make('a'), make('b')] }).catch((e) => e);
    expect(err).toBeInstanceOf(XgifError);
    expect(err.code).toBe('NOT_FOUND');
    expect(err.details).toContain('a: post not found');
    expect(err.details).toContain('b: post not found');
  });

  test('throws UPSTREAM when providers fail without a definitive not-found', async () => {
    const make = (name: string): Provider => ({
      name,
      async fetch() {
        throw new ProviderError('upstream', 'HTTP 503');
      },
    });
    const err = await fetchTweet('1', { providers: [make('a'), make('b')] }).catch((e) => e);
    expect(err).toBeInstanceOf(XgifError);
    expect(err.code).toBe('UPSTREAM');
  });

  test('treats a not-found from one provider as NOT_FOUND when the rest are unreachable', async () => {
    const notFound: Provider = {
      name: 'a',
      async fetch() {
        throw new ProviderError('not_found', 'post not found');
      },
    };
    const unreachable: Provider = {
      name: 'b',
      async fetch() {
        throw new ProviderError('upstream', 'HTTP 403');
      },
    };
    const err = await fetchTweet('1', { providers: [notFound, unreachable] }).catch((e) => e);
    expect(err).toBeInstanceOf(XgifError);
    expect(err.code).toBe('NOT_FOUND');
    expect(err.details).toContain('b: HTTP 403');
  });
});
