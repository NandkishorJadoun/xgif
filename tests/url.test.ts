import { describe, expect, test } from 'bun:test';
import { XgifError } from '../src/errors.ts';
import { isShortLink, parseTweetUrl, resolveTweetRef } from '../src/url.ts';

describe('parseTweetUrl', () => {
  const accepted: [string, string, string | undefined][] = [
    ['https://x.com/BAKKOOONN/status/1696256659889565950', '1696256659889565950', 'BAKKOOONN'],
    ['https://twitter.com/jack/status/20', '20', 'jack'],
    ['https://x.com/jack/status/20?s=20&t=abcDEF', '20', 'jack'],
    ['https://x.com/jack/status/20/', '20', 'jack'],
    ['https://x.com/jack/status/20/video/1', '20', 'jack'],
    ['https://x.com/jack/statuses/20', '20', 'jack'],
    ['https://mobile.x.com/jack/status/20', '20', 'jack'],
    ['https://mobile.twitter.com/jack/status/20', '20', 'jack'],
    ['https://www.twitter.com/jack/status/20', '20', 'jack'],
    ['https://m.twitter.com/jack/status/20', '20', 'jack'],
    ['https://x.com/i/status/20', '20', undefined],
    ['https://twitter.com/i/web/status/20', '20', undefined],
    ['https://x.com/i/web/status/20', '20', undefined],
    ['https://x.com/status/20', '20', undefined],
    ['x.com/jack/status/20', '20', 'jack'],
    ['http://x.com/jack/status/20', '20', 'jack'],
    ['https://fxtwitter.com/jack/status/20', '20', 'jack'],
    ['https://vxtwitter.com/jack/status/20', '20', 'jack'],
    ['https://fixupx.com/jack/status/20', '20', 'jack'],
    ['20', '20', undefined],
  ];

  for (const [input, id, username] of accepted) {
    test(`accepts ${input}`, () => {
      expect(parseTweetUrl(input)).toEqual({ id, username });
    });
  }

  const rejected = [
    '',
    'hello world',
    'https://example.com/jack/status/20',
    'https://x.com.evil.example/jack/status/20',
    'https://notx.com/jack/status/20',
    'https://nitter.net/jack/status/20',
    'https://x.com/jack',
    'https://x.com/jack/status/',
    'https://x.com/jack/status/123456789012345678901234567', // longer than any status id
    'https://x.com/jack/statuses/abc',
    'ftp://x.com/jack/status/20',
    'javascript:alert(1)',
    'https://x.com/this_handle_is_too_long/status/20',
  ];

  for (const input of rejected) {
    test(`rejects ${JSON.stringify(input)}`, () => {
      expect(parseTweetUrl(input)).toBeNull();
    });
  }
});

describe('isShortLink', () => {
  test('recognizes t.co links', () => {
    expect(isShortLink('https://t.co/abc123')).toBe(true);
    expect(isShortLink('t.co/abc123')).toBe(true);
    expect(isShortLink('http://t.co/abc123')).toBe(true);
  });

  test('does not treat other hosts as short links', () => {
    expect(isShortLink('https://x.com/jack/status/20')).toBe(false);
    expect(isShortLink('https://example.com/t.co/abc')).toBe(false);
    expect(isShortLink('nonsense')).toBe(false);
  });
});

describe('resolveTweetRef', () => {
  test('returns direct post links without any network call', async () => {
    let called = 0;
    const fetchImpl = (async () => {
      called++;
      throw new Error('should not be called');
    }) as unknown as typeof fetch;
    const ref = await resolveTweetRef('https://x.com/jack/status/20', { fetchImpl });
    expect(ref).toEqual({ id: '20', username: 'jack' });
    expect(called).toBe(0);
  });

  test('follows a t.co redirect to the final post URL', async () => {
    const res = new Response('', { status: 200 });
    Object.defineProperty(res, 'url', { value: 'https://x.com/jack/status/20?s=20' });
    const fetchImpl = (async () => res) as unknown as typeof fetch;
    const ref = await resolveTweetRef('https://t.co/abc123', { fetchImpl });
    expect(ref).toEqual({ id: '20', username: 'jack' });
  });

  test('throws INVALID_URL for non-post links', async () => {
    await expect(resolveTweetRef('https://example.com/hello')).rejects.toMatchObject({
      code: 'INVALID_URL',
    });
  });

  test('throws INVALID_URL when a t.co link does not lead to a post', async () => {
    const res = new Response('', { status: 200 });
    Object.defineProperty(res, 'url', { value: 'https://example.com/somewhere-else' });
    const fetchImpl = (async () => res) as unknown as typeof fetch;
    const err = await resolveTweetRef('https://t.co/abc123', { fetchImpl }).catch((e) => e);
    expect(err).toBeInstanceOf(XgifError);
    expect(err.code).toBe('INVALID_URL');
    expect(err.details).toContain('example.com/somewhere-else');
  });
});
