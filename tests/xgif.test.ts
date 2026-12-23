import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { XgifError } from '../src/errors.ts';
import { findTools, type ToolPaths } from '../src/gif.ts';
import { downloadGifs, inspectPost, type XgifEvent } from '../src/xgif.ts';
import { makeSampleMp4 } from './helpers.ts';

let tools: ToolPaths | null = null;
try {
  tools = findTools();
} catch {
  tools = null;
}
const needsTools = test.skipIf(!tools);

const gifFixture = await Bun.file(new URL('./fixtures/fxtwitter-gif.json', import.meta.url)).json();
const videoFixture = await Bun.file(new URL('./fixtures/fxtwitter-video.json', import.meta.url)).json();

const GIF_ID = '1696256659889565950';

/** A copy of the GIF fixture with a second GIF attached. */
function withSecondGif(): any {
  const copy = structuredClone(gifFixture);
  const second = structuredClone(copy.tweet.media.all[0]);
  const url = 'https://video.twimg.com/tweet_video/SECOND_GIF.mp4';
  second.id = 'second';
  second.url = url;
  second.formats = [{ ...second.formats[0], url }];
  second.variants = [{ ...second.variants[0], url }];
  copy.tweet.media.all.push(second);
  return copy;
}

const twoGifFixture = withSecondGif();

interface MockOptions {
  twoGifs?: boolean;
  mp4?: Uint8Array;
  status?: number;
}

function makeFetch(opts: MockOptions = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);

    if (url.startsWith('https://api.fxtwitter.com/i/status/')) {
      const id = url.split('/').pop()!;
      if (opts.status && opts.status !== 200) {
        return new Response(JSON.stringify({ code: opts.status, message: 'ERR', tweet: null }), {
          status: opts.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (id === GIF_ID) {
        return new Response(JSON.stringify(opts.twoGifs ? twoGifFixture : gifFixture), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (id === '1437837908011016192') {
        return new Response(JSON.stringify(videoFixture), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 404, message: 'NOT_FOUND', tweet: null }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.startsWith('https://video.twimg.com/')) {
      if (!opts.mp4) return new Response('no media', { status: 500 });
      return new Response(opts.mp4, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
    }

    // Simulate the fallback mirrors being unreachable.
    return new Response('unavailable', { status: 503 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const tempDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('downloadGifs', () => {
  let mp4: Uint8Array;

  beforeAll(async () => {
    if (!tools) return;
    const dir = await makeTempDir('xgif-xgif-test-');
    const sample = join(dir, 'sample.mp4');
    await makeSampleMp4(tools.ffmpeg, sample, { width: 320, height: 180, rate: 30, duration: 1.5 });
    mp4 = new Uint8Array(await readFile(sample));
  });

  afterAll(async () => {
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  needsTools('downloads a post GIF and writes an optimized GIF plus optional MP4', async () => {
    const outDir = await makeTempDir('xgif-out-');
    const { fetchImpl, calls } = makeFetch({ mp4 });
    const events: XgifEvent[] = [];

    const result = await downloadGifs(`https://x.com/BAKKOOONN/status/${GIF_ID}?s=20`, {
      out: outDir,
      width: 160,
      fps: 10,
      colors: 64,
      lossy: 40,
      keepMp4: true,
      fetchImpl,
      tools: tools!,
      onEvent: (e) => events.push(e),
    });

    expect(result.infoOnly).toBe(false);
    expect(result.tweet.id).toBe(GIF_ID);
    expect(result.tweet.screenName).toBe('BAKKOOONN');
    expect(result.tweet.source).toBe('fxtwitter');
    expect(result.gifs).toHaveLength(1);

    const gif = result.gifs[0];
    expect(gif.index).toBe(1);
    expect(gif.tweetIndex).toBe(1);
    expect(gif.gifPath).toBe(join(outDir, `BAKKOOONN_${GIF_ID}.gif`));
    expect(gif.width).toBe(160);
    expect(gif.height).toBe(90);
    expect(gif.frames).toBeGreaterThanOrEqual(13);
    expect(gif.frames).toBeLessThanOrEqual(17);
    expect(gif.mp4Bytes).toBe(mp4.byteLength);
    expect(gif.sourceUrl).toBe('https://video.twimg.com/tweet_video/F4pQYF1aQAES7Xe.mp4');
    expect(gif.mp4Path).toBe(join(outDir, `BAKKOOONN_${GIF_ID}.mp4`));

    const gifBytes = new Uint8Array(await readFile(gif.gifPath!));
    expect(String.fromCharCode(...gifBytes.subarray(0, 6))).toBe('GIF89a');
    expect(gifBytes.byteLength).toBe(gif.bytes!);
    expect((await stat(gif.mp4Path!)).size).toBe(mp4.byteLength);

    expect(events.map((e) => e.type)).toEqual(['tweet', 'download', 'convert', 'done']);
    expect(calls[0]).toContain(`api.fxtwitter.com/i/status/${GIF_ID}`);
    expect(calls.some((u) => u.startsWith('https://video.twimg.com/tweet_video/'))).toBe(true);
  });

  needsTools('honours an explicit .gif output file', async () => {
    const outDir = await makeTempDir('xgif-out-');
    const target = join(outDir, 'nested', 'my-cat.gif');
    const { fetchImpl } = makeFetch({ mp4 });

    const result = await downloadGifs(`https://x.com/BAKKOOONN/status/${GIF_ID}`, {
      out: target,
      width: 120,
      fps: 8,
      fetchImpl,
      tools: tools!,
    });

    expect(result.gifs[0].gifPath).toBe(target);
    expect((await stat(target)).size).toBeGreaterThan(0);
    expect(result.gifs[0].mp4Path).toBeUndefined();
    // No MP4 kept unless asked for.
    expect(await readdir(join(outDir, 'nested'))).toEqual(['my-cat.gif']);
  });

  needsTools('downloads and names every GIF in the post, and --index picks one', async () => {
    const outDir = await makeTempDir('xgif-out-');
    const { fetchImpl } = makeFetch({ mp4, twoGifs: true });

    const all = await downloadGifs(`https://x.com/BAKKOOONN/status/${GIF_ID}`, {
      out: outDir,
      width: 120,
      fps: 8,
      fetchImpl,
      tools: tools!,
    });
    expect(all.gifs.map((g) => g.gifPath)).toEqual([
      join(outDir, `BAKKOOONN_${GIF_ID}_1.gif`),
      join(outDir, `BAKKOOONN_${GIF_ID}_2.gif`),
    ]);
    expect(all.gifs.map((g) => g.tweetIndex)).toEqual([1, 2]);
    expect(all.gifs[1].sourceUrl).toBe('https://video.twimg.com/tweet_video/SECOND_GIF.mp4');

    const secondDir = await makeTempDir('xgif-out-');
    const one = await downloadGifs(`https://x.com/BAKKOOONN/status/${GIF_ID}`, {
      out: secondDir,
      width: 120,
      fps: 8,
      index: 2,
      fetchImpl,
      tools: tools!,
    });
    expect(one.gifs).toHaveLength(1);
    expect(one.gifs[0].tweetIndex).toBe(2);
    expect(one.gifs[0].gifPath).toBe(join(secondDir, `BAKKOOONN_${GIF_ID}_2.gif`));
    expect(one.gifs[0].sourceUrl).toBe('https://video.twimg.com/tweet_video/SECOND_GIF.mp4');

    const tooBig = await downloadGifs(`https://x.com/BAKKOOONN/status/${GIF_ID}`, {
      out: secondDir,
      index: 5,
      fetchImpl,
      tools: tools!,
    }).catch((e) => e);
    expect(tooBig).toBeInstanceOf(XgifError);
    expect(tooBig.code).toBe('USAGE');
  });

  test('infoOnly returns metadata without downloading, converting or needing the tools', async () => {
    const outDir = await makeTempDir('xgif-out-');
    const { fetchImpl, calls } = makeFetch({ mp4 });
    const result = await downloadGifs(`https://x.com/BAKKOOONN/status/${GIF_ID}`, {
      out: outDir,
      infoOnly: true,
      fetchImpl,
    });

    expect(result.infoOnly).toBe(true);
    expect(result.gifs).toHaveLength(1);
    expect(result.gifs[0].gifPath).toBeUndefined();
    expect(result.gifs[0].sourceUrl).toBe('https://video.twimg.com/tweet_video/F4pQYF1aQAES7Xe.mp4');
    expect(result.gifs[0].width).toBe(540);
    expect(result.gifs[0].height).toBe(400);
    expect(calls.every((u) => u.startsWith('https://api.fxtwitter.com/'))).toBe(true);
    expect(await readdir(outDir)).toEqual([]);
  });

  test('explains when a post only has a video', async () => {
    const { fetchImpl } = makeFetch({ mp4 });
    const err = await downloadGifs('https://x.com/spazzaneve17/status/1437837908011016192', {
      out: await makeTempDir('xgif-out-'),
      fetchImpl,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(XgifError);
    expect(err.code).toBe('NO_GIF');
    expect(err.message).toContain('video');
  });

  test('reports a not-found post', async () => {
    const { fetchImpl } = makeFetch({ mp4 });
    const err = await downloadGifs('https://x.com/nobody/status/1111111111111111111', {
      out: await makeTempDir('xgif-out-'),
      fetchImpl,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(XgifError);
    expect(err.code).toBe('NOT_FOUND');
  });

  test('validates options before touching the network', async () => {
    const { fetchImpl, calls } = makeFetch({ mp4 });
    const err = await downloadGifs(`https://x.com/BAKKOOONN/status/${GIF_ID}`, {
      width: -5,
      fetchImpl,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(XgifError);
    expect(err.code).toBe('USAGE');
    expect(calls).toEqual([]);
  });

  test('rejects links that are not posts on X', async () => {
    const { fetchImpl, calls } = makeFetch({ mp4 });
    const err = await downloadGifs('https://example.com/not-a-post', { fetchImpl }).catch((e) => e);
    expect(err).toBeInstanceOf(XgifError);
    expect(err.code).toBe('INVALID_URL');
    expect(calls).toEqual([]);
  });
});

describe('inspectPost', () => {
  test('returns post metadata and GIF source URLs', async () => {
    const { fetchImpl } = makeFetch();
    const info = await inspectPost(`https://x.com/i/status/${GIF_ID}`, { fetchImpl });
    expect(info.screenName).toBe('BAKKOOONN');
    expect(info.gifs).toHaveLength(1);
    expect(info.gifs[0].url).toBe('https://video.twimg.com/tweet_video/F4pQYF1aQAES7Xe.mp4');
    expect(info.source).toBe('fxtwitter');
  });
});
