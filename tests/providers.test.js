import { describe, expect, test } from 'bun:test';
import { PROVIDERS, extractFxTweet, extractVxTweet } from '../src/providers.js';

/** Shape of an FxTwitter /i/status/<id> response (trimmed to the fields we read). */
function fxResponse(mediaAll, overrides = {}) {
  return {
    code: 200,
    message: 'OK',
    tweet: {
      id: '2135347767434502449',
      url: 'https://x.com/troyyixq/status/2135347767434502449',
      text: 'when the beat drops',
      created_at: 'Mon Dec 23 10:00:00 +0000 2024',
      author: { screen_name: 'troyyixq', name: 'Troy' },
      media: { all: mediaAll },
      ...overrides,
    },
  };
}

const fxGif = {
  type: 'gif',
  id: 'gif-1',
  url: 'https://video.twimg.com/tweet_video/HaJHdVDXcAAd4zM.mp4',
  width: 400,
  height: 400,
  thumbnail_url: 'https://pbs.twimg.com/tweet_video_thumb/HaJHdVDXcAAd4zM.jpg',
  formats: [
    { url: 'https://video.twimg.com/tweet_video/HaJHdVDXcAAd4zM.mp4', container: 'mp4', bitrate: 832000 },
    { url: 'https://video.twimg.com/tweet_video/HaJHdVDXcAAd4zM-low.mp4', container: 'mp4', bitrate: 256000 },
  ],
};

describe('extractFxTweet', () => {
  test('normalizes a post with a native GIF', () => {
    const tweet = extractFxTweet(fxResponse([fxGif]));
    expect(tweet.id).toBe('2135347767434502449');
    expect(tweet.url).toBe('https://x.com/troyyixq/status/2135347767434502449');
    expect(tweet.screenName).toBe('troyyixq');
    expect(tweet.authorName).toBe('Troy');
    expect(tweet.text).toBe('when the beat drops');
    expect(tweet.source).toBe('fxtwitter');
    expect(tweet.otherMedia).toEqual([]);
    expect(tweet.gifs).toHaveLength(1);
    expect(tweet.gifs[0]).toEqual({
      id: 'gif-1',
      url: 'https://video.twimg.com/tweet_video/HaJHdVDXcAAd4zM.mp4',
      variants: [
        { url: 'https://video.twimg.com/tweet_video/HaJHdVDXcAAd4zM.mp4', bitrate: 832000 },
        { url: 'https://video.twimg.com/tweet_video/HaJHdVDXcAAd4zM-low.mp4', bitrate: 256000 },
      ],
      width: 400,
      height: 400,
      thumbnailUrl: 'https://pbs.twimg.com/tweet_video_thumb/HaJHdVDXcAAd4zM.jpg',
    });
  });

  test('keeps GIFs in order and records photos/videos as other media', () => {
    const tweet = extractFxTweet(
      fxResponse([
        { type: 'photo', url: 'https://pbs.twimg.com/media/a.jpg' },
        fxGif,
        { type: 'gif', url: 'https://video.twimg.com/tweet_video/second.mp4', width: 320, height: 240 },
        { type: 'video', url: 'https://video.twimg.com/ext_tw_video/third.mp4' },
      ]),
    );
    expect(tweet.gifs.map((gif) => gif.url)).toEqual([
      'https://video.twimg.com/tweet_video/HaJHdVDXcAAd4zM.mp4',
      'https://video.twimg.com/tweet_video/second.mp4',
    ]);
    expect(tweet.gifs[1].variants).toEqual([
      { url: 'https://video.twimg.com/tweet_video/second.mp4', bitrate: 0 },
    ]);
    expect(tweet.otherMedia).toEqual(['photo', 'video']);
  });

  test('picks the highest-bitrate mp4 and ignores HLS playlists', () => {
    const tweet = extractFxTweet(
      fxResponse([
        {
          type: 'gif',
          url: 'https://video.twimg.com/tweet_video/only.m3u8',
          variants: [
            { url: 'https://video.twimg.com/tweet_video/only.m3u8', content_type: 'application/x-mpegURL' },
            { url: 'https://video.twimg.com/tweet_video/only.mp4', container: 'mp4', bitrate: 100 },
          ],
        },
      ]),
    );
    expect(tweet.gifs[0].url).toBe('https://video.twimg.com/tweet_video/only.mp4');
  });

  test('reports a GIF with only an HLS playlist as unusable instead of crashing', () => {
    const tweet = extractFxTweet(
      fxResponse([
        {
          type: 'gif',
          url: 'https://video.twimg.com/tweet_video/only.m3u8',
          variants: [{ url: 'https://video.twimg.com/tweet_video/only.m3u8', content_type: 'application/x-mpegURL' }],
        },
      ]),
    );
    expect(tweet.gifs).toEqual([]);
    expect(tweet.otherMedia).toHaveLength(1);
    expect(tweet.otherMedia[0]).toMatch(/^unusable-gif \(.*no MP4 variant.*\)$/);
  });

  test('post with only a video yields no GIFs', () => {
    const tweet = extractFxTweet(
      fxResponse([
        {
          type: 'video',
          url: 'https://video.twimg.com/ext_tw_video/abc.mp4',
          formats: [{ url: 'https://video.twimg.com/ext_tw_video/abc.mp4', container: 'mp4' }],
        },
      ]),
    );
    expect(tweet.gifs).toEqual([]);
    expect(tweet.otherMedia).toEqual(['video']);
  });

  test('falls back to the id we asked for and omits an undefined handle', () => {
    const tweet = extractFxTweet(
      { tweet: { id: undefined, text: 'no author', author: {}, media: { all: [] } } },
      '999',
    );
    expect(tweet.id).toBe('999');
    expect(tweet.screenName).toBeUndefined();
    expect(tweet.url).toBe('https://x.com/i/status/999');
  });

  test('handles missing media and missing text', () => {
    const tweet = extractFxTweet({ tweet: { id: '5', author: { screen_name: 'a' } } });
    expect(tweet.gifs).toEqual([]);
    expect(tweet.text).toBeUndefined();
    expect(tweet.otherMedia).toEqual([]);
  });

  test('rejects a response that is not a post', () => {
    for (const bad of [{}, { tweet: null }, { code: 404, message: 'NOT_FOUND' }, null, undefined]) {
      expect(() => extractFxTweet(bad, '1')).toThrow(/did not contain a post/);
    }
  });
});

describe('extractVxTweet', () => {
  test('normalizes a vxTwitter response and reads dimensions from `size`', () => {
    const tweet = extractVxTweet({
      tweetID: '2135347767434502449',
      user_screen_name: 'troyyixq',
      user_name: 'Troy',
      text: 'when the beat drops',
      date: 'Mon Dec 23 10:00:00 +0000 2024',
      media_extended: [
        {
          type: 'gif',
          url: 'https://video.twimg.com/tweet_video/HaJHdVDXcAAd4zM.mp4',
          size: { width: 400, height: 400 },
        },
      ],
    });
    expect(tweet.id).toBe('2135347767434502449');
    expect(tweet.url).toBe('https://x.com/troyyixq/status/2135347767434502449');
    expect(tweet.screenName).toBe('troyyixq');
    expect(tweet.authorName).toBe('Troy');
    expect(tweet.source).toBe('vxtwitter');
    expect(tweet.gifs).toEqual([
      {
        id: undefined,
        url: 'https://video.twimg.com/tweet_video/HaJHdVDXcAAd4zM.mp4',
        variants: [{ url: 'https://video.twimg.com/tweet_video/HaJHdVDXcAAd4zM.mp4', bitrate: 0 }],
        width: 400,
        height: 400,
        thumbnailUrl: undefined,
      },
    ]);
    expect(tweet.otherMedia).toEqual([]);
  });

  test('maps image media to photo and keeps videos separate', () => {
    const tweet = extractVxTweet({
      tweetID: '42',
      user_screen_name: 'alice',
      media_extended: [
        { type: 'image', url: 'https://pbs.twimg.com/media/a.jpg' },
        { type: 'video', url: 'https://video.twimg.com/ext_tw_video/v.mp4' },
      ],
    });
    expect(tweet.gifs).toEqual([]);
    expect(tweet.otherMedia).toEqual(['photo', 'video']);
    expect(tweet.url).toBe('https://x.com/alice/status/42');
  });

  test('falls back to /i/status/<id> when the handle is missing', () => {
    const tweet = extractVxTweet({ tweetID: '42', media_extended: [] });
    expect(tweet.url).toBe('https://x.com/i/status/42');
    expect(tweet.text).toBeUndefined();
  });

  test('rejects a response without a tweetID', () => {
    for (const bad of [{}, null, { media_extended: [] }, undefined]) {
      expect(() => extractVxTweet(bad)).toThrow(/did not contain a post/);
    }
  });
});

describe('PROVIDERS', () => {
  test('tries FxTwitter first, then vxTwitter, and both expose fetch()', () => {
    expect(PROVIDERS.map((provider) => provider.name)).toEqual(['fxtwitter', 'vxtwitter']);
    for (const provider of PROVIDERS) expect(typeof provider.fetch).toBe('function');
  });
});
