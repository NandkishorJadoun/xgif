import { describe, expect, test } from 'bun:test';
import { isTcoLink, parsePostLink, parseTweetUrl, TCO_HINT, URL_HINT } from '../src/xurl.js';
import { XgifError } from '../src/errors.js';

describe('parseTweetUrl', () => {
  test('parses a standard x.com post link', () => {
    expect(parseTweetUrl('https://x.com/troyyixq/status/2135347767434502449')).toEqual({
      id: '2135347767434502449',
      username: 'troyyixq',
    });
  });

  test('ignores query strings and trailing slashes', () => {
    expect(
      parseTweetUrl('https://x.com/troyyixq/status/2135347767434502449?s=20&t=abc/'),
    ).toEqual({ id: '2135347767434502449', username: 'troyyixq' });
  });

  test('accepts twitter.com, mobile/www/m hosts and upper-case hosts', () => {
    for (const host of ['twitter.com', 'www.x.com', 'mobile.twitter.com', 'm.x.com', 'X.COM']) {
      expect(parseTweetUrl(`https://${host}/alice/status/42`)).toEqual({ id: '42', username: 'alice' });
    }
  });

  test('accepts /i/status/, /i/web/status/, /status/ and /statuses/ shapes', () => {
    expect(parseTweetUrl('https://x.com/i/status/123456')).toEqual({ id: '123456', username: undefined });
    expect(parseTweetUrl('https://x.com/i/web/status/123456')).toEqual({ id: '123456', username: undefined });
    expect(parseTweetUrl('https://x.com/status/123456')).toEqual({ id: '123456', username: undefined });
    expect(parseTweetUrl('https://twitter.com/alice/statuses/123456')).toEqual({
      id: '123456',
      username: 'alice',
    });
  });

  test('treats the literal handle "i" as anonymous', () => {
    expect(parseTweetUrl('https://x.com/i/status/99')).toEqual({ id: '99', username: undefined });
  });

  test('accepts mirror hosts people paste from their address bar', () => {
    for (const host of ['fxtwitter.com', 'vxtwitter.com', 'fixupx.com', 'fixvx.com', 'twittpr.com']) {
      expect(parseTweetUrl(`https://${host}/bob/status/777`)).toEqual({ id: '777', username: 'bob' });
    }
  });

  test('accepts scheme-less links and bare numeric ids', () => {
    expect(parseTweetUrl('x.com/carol/status/555')).toEqual({ id: '555', username: 'carol' });
    expect(parseTweetUrl('2135347767434502449')).toEqual({ id: '2135347767434502449' });
    expect(parseTweetUrl('  2135347767434502449  ')).toEqual({ id: '2135347767434502449' });
  });

  test('rejects other hosts and lookalikes', () => {
    for (const raw of [
      'https://example.com/user/status/123',
      'https://x.com.evil.example/user/status/123',
      'https://notx.com/user/status/123',
      'https://t.co/abc123',
    ]) {
      expect(parseTweetUrl(raw)).toBeNull();
    }
  });

  test('rejects non-post paths, non-numeric ids, bad schemes and junk', () => {
    for (const raw of [
      '',
      '   ',
      null,
      undefined,
      12345,
      'hello world',
      'https://x.com/troyyixq',
      'https://x.com/troyyixq/status/notanid',
      'https://x.com/troyyixq/status/',
      'ftp://x.com/user/status/123',
      'https://x.com/user/status/123456789012345678901234567890',
    ]) {
      expect(parseTweetUrl(raw)).toBeNull();
    }
  });
});

describe('isTcoLink', () => {
  test('detects t.co links with or without a scheme', () => {
    expect(isTcoLink('https://t.co/abc123')).toBe(true);
    expect(isTcoLink('t.co/abc123')).toBe(true);
    expect(isTcoLink('  http://t.co/xyz  ')).toBe(true);
  });

  test('is false for everything else', () => {
    for (const raw of ['https://x.com/a/status/1', 'https://example.com/t.co/x', '', null, undefined, 42]) {
      expect(isTcoLink(raw)).toBe(false);
    }
  });
});

describe('parsePostLink', () => {
  test('returns the parsed reference for valid links', () => {
    expect(parsePostLink('https://x.com/a/status/1')).toEqual({ id: '1', username: 'a' });
  });

  test('throws INVALID_URL for junk, with the URL hint as detail', () => {
    try {
      parsePostLink('https://example.com/nope');
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(XgifError);
      expect(err.code).toBe('INVALID_URL');
      expect(err.details).toBe(URL_HINT);
    }
  });

  test('throws INVALID_URL with the t.co hint for short links', () => {
    try {
      parsePostLink('https://t.co/abc');
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(XgifError);
      expect(err.code).toBe('INVALID_URL');
      expect(err.details).toBe(TCO_HINT);
      expect(err.message).toMatch(/t\.co/);
    }
  });
});
