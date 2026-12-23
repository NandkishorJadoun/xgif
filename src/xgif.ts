import { copyFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { XgifError, errorMessage } from './errors.ts';
import { convertToGif, findTools, type GifStats, type ToolPaths } from './gif.ts';
import { fetchTweetInfo, type GifMedia, type TweetInfo } from './providers.ts';
import { resolveTweetRef } from './url.ts';

const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const DEFAULTS = {
  /** Max GIF width in px. Source GIFs are never upscaled. */
  width: 480,
  /** Max GIF frame rate. Source GIFs are never upsampled. */
  fps: 20,
  /** Palette size. */
  colors: 256,
  /** gifsicle --lossy level (0 disables). */
  lossy: 120,
  /** Default output directory (relative to the current directory). */
  out: 'out',
} as const;

export interface RunOptions {
  /** Output .gif file (single GIF) or output directory. Default: ./out/ */
  out?: string;
  width?: number;
  fps?: number;
  colors?: number;
  lossy?: number;
  /** 1-based GIF index inside the post. Default: every GIF in the post. */
  index?: number;
  /** Also save the source MP4 next to the GIF. */
  keepMp4?: boolean;
  /** Look up metadata only; don't download or convert. */
  infoOnly?: boolean;
  /** Override fetch (tests). */
  fetchImpl?: typeof fetch;
  /** Metadata request timeout in ms. */
  timeoutMs?: number;
  /** Media download timeout in ms. */
  mediaTimeoutMs?: number;
  /** Override tool paths (tests). */
  tools?: ToolPaths;
  onEvent?: (event: XgifEvent) => void;
}

export type XgifEvent =
  | { type: 'tweet'; tweet: TweetInfo }
  | { type: 'download'; index: number; total: number; url: string }
  | { type: 'convert'; index: number; total: number; output: string }
  | { type: 'done'; index: number; total: number; output: GifOutput };

export interface GifOutput {
  /** 1-based among the GIFs being produced in this run. */
  index: number;
  /** 1-based among all GIFs attached to the post. */
  tweetIndex: number;
  sourceUrl: string;
  gifPath?: string;
  bytes?: number;
  width?: number;
  height?: number;
  frames?: number;
  targetWidth?: number;
  targetFps?: number;
  mp4Bytes: number;
  /** Present only with keepMp4. */
  mp4Path?: string;
  conversionMs?: number;
  stats?: GifStats;
}

export interface RunResult {
  tweet: {
    id: string;
    url: string;
    screenName?: string;
    authorName?: string;
    text?: string;
    createdAt?: string;
    source: string;
  };
  gifs: GifOutput[];
  infoOnly: boolean;
}

interface NormalizedOptions {
  out?: string;
  width: number;
  fps: number;
  colors: number;
  lossy: number;
  index?: number;
  keepMp4: boolean;
  infoOnly: boolean;
  timeoutMs: number;
  mediaTimeoutMs: number;
}

function normalizeOptions(opts: RunOptions): NormalizedOptions {
  const width = opts.width ?? DEFAULTS.width;
  const fps = opts.fps ?? DEFAULTS.fps;
  const colors = opts.colors ?? DEFAULTS.colors;
  const lossy = opts.lossy ?? DEFAULTS.lossy;

  if (!Number.isFinite(width) || width < 0 || width > 4096) {
    throw new XgifError('USAGE', '--width must be between 0 (original) and 4096.');
  }
  if (!Number.isFinite(fps) || fps < 0 || fps > 120) {
    throw new XgifError('USAGE', '--fps must be between 0 (original) and 120.');
  }
  if (!Number.isInteger(colors) || colors < 2 || colors > 256) {
    throw new XgifError('USAGE', '--colors must be an integer between 2 and 256.');
  }
  if (!Number.isFinite(lossy) || lossy < 0 || lossy > 500) {
    throw new XgifError('USAGE', '--lossy must be between 0 (off) and 500.');
  }
  if (opts.index !== undefined && (!Number.isInteger(opts.index) || opts.index < 1)) {
    throw new XgifError('USAGE', '--index must be a positive integer (1 = first GIF in the post).');
  }
  if (opts.out !== undefined && !opts.out.trim()) {
    throw new XgifError('USAGE', '--out must not be empty.');
  }

  return {
    out: opts.out?.trim(),
    width,
    fps,
    colors,
    lossy,
    index: opts.index,
    keepMp4: !!opts.keepMp4,
    infoOnly: !!opts.infoOnly,
    timeoutMs: opts.timeoutMs ?? 15_000,
    mediaTimeoutMs: opts.mediaTimeoutMs ?? 90_000,
  };
}

function noGifError(tweet: TweetInfo): XgifError {
  const others = tweet.otherMedia;
  let message: string;
  if (others.some((t) => t === 'video')) {
    message = 'That post contains a video, not a native X GIF. xgif only converts GIFs.';
  } else if (others.some((t) => t === 'photo')) {
    message = 'That post contains photos, not a GIF.';
  } else if (others.length) {
    message = `That post contains ${others.join(', ')}, not a GIF.`;
  } else {
    message = 'No GIF found in that post. (GIFs inside quoted posts are not scanned.)';
  }
  return new XgifError('NO_GIF', message, `Post: ${tweet.url}`);
}

async function fetchMedia(url: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<Uint8Array> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchImpl(url, {
        redirect: 'follow',
        headers: {
          'User-Agent': BROWSER_UA,
          Referer: 'https://x.com/',
          Accept: 'video/mp4,video/*;q=0.9,*/*;q=0.5',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        lastError = new XgifError('DOWNLOAD', `X's media server returned HTTP ${res.status}.`);
        // 4xx other than 429 is not going to get better by retrying.
        if (res.status >= 400 && res.status < 500 && res.status !== 429) throw lastError;
      } else {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (!bytes.byteLength) throw new XgifError('DOWNLOAD', 'The downloaded GIF video was empty.');
        return bytes;
      }
    } catch (err) {
      if (err instanceof XgifError && err.code === 'DOWNLOAD' && /HTTP 4\d\d/.test(err.message) && !/429/.test(err.message)) {
        throw err;
      }
      lastError = err;
    }
    if (attempt < 2) await Bun.sleep(500 * (attempt + 1));
  }
  if (lastError instanceof XgifError) throw lastError;
  throw new XgifError('DOWNLOAD', 'Could not download the GIF video from X.', errorMessage(lastError));
}

/**
 * Decide where each GIF goes.
 *   out omitted            → ./out/<name>.gif
 *   out ends with ".gif"   → that exact file (multiple GIFs: <stem>_1.gif, …)
 *   anything else          → directory, files keep their default names
 */
async function planOutputPaths(outOpt: string | undefined, names: string[]): Promise<string[]> {
  if (!outOpt) return names.map((name) => join(DEFAULTS.out, name));

  const fileMode = /\.gif$/i.test(outOpt);
  if (fileMode) {
    if (names.length === 1) return [outOpt];
    const dir = dirname(outOpt);
    const stem = outOpt.slice(0, -4);
    return names.map((_, i) => `${stem}_${i + 1}.gif`);
  }

  // Directory mode. Create it up front so mistakes surface early.
  try {
    const info = await stat(outOpt).catch(() => null);
    if (info && !info.isDirectory()) {
      throw new XgifError(
        'IO',
        `Output path "${outOpt}" already exists and is not a directory.`,
        'Pass a directory, or a file name ending in .gif.',
      );
    }
    await mkdir(outOpt, { recursive: true });
  } catch (err) {
    if (err instanceof XgifError) throw err;
    throw new XgifError('IO', `Could not create output directory "${outOpt}".`, errorMessage(err));
  }
  return names.map((name) => join(outOpt, name));
}

/**
 * Download the GIF(s) from an X post and convert them to optimized GIF files.
 * This is the main entry point used by both the CLI and the web UI.
 */
export async function downloadGifs(rawUrl: string, opts: RunOptions = {}): Promise<RunResult> {
  const emit = opts.onEvent ?? (() => {});
  const cfg = normalizeOptions(opts);
  const fetchImpl = opts.fetchImpl ?? fetch;

  const ref = await resolveTweetRef(rawUrl, { fetchImpl, timeoutMs: cfg.timeoutMs });
  const tweet = await fetchTweetInfo(ref, { fetchImpl, timeoutMs: cfg.timeoutMs });
  emit({ type: 'tweet', tweet });

  const total = tweet.gifs.length;
  if (total === 0) throw noGifError(tweet);

  let selected: { gif: GifMedia; tweetIndex: number }[];
  if (cfg.index !== undefined) {
    if (cfg.index > total) {
      throw new XgifError(
        'USAGE',
        `--index ${cfg.index} is out of range: that post has ${total} GIF${total === 1 ? '' : 's'}.`,
      );
    }
    selected = [{ gif: tweet.gifs[cfg.index - 1], tweetIndex: cfg.index }];
  } else {
    selected = tweet.gifs.map((gif, i) => ({ gif, tweetIndex: i + 1 }));
  }

  const result: RunResult = {
    tweet: {
      id: tweet.id,
      url: tweet.url,
      screenName: tweet.screenName,
      authorName: tweet.authorName,
      text: tweet.text,
      createdAt: tweet.createdAt,
      source: tweet.source,
    },
    gifs: [],
    infoOnly: cfg.infoOnly,
  };

  if (cfg.infoOnly) {
    result.gifs = selected.map(({ gif, tweetIndex }) => ({
      index: selected.findIndex((s) => s.tweetIndex === tweetIndex) + 1,
      tweetIndex,
      sourceUrl: gif.url,
      width: gif.width,
      height: gif.height,
      mp4Bytes: 0,
    }));
    return result;
  }

  const tools = opts.tools ?? findTools();
  const stem = `${(tweet.screenName || 'x').replace(/[^A-Za-z0-9_]/g, '_')}_${tweet.id}`;
  const names = selected.map(({ tweetIndex }) =>
    tweet.gifs.length === 1 ? `${stem}.gif` : `${stem}_${tweetIndex}.gif`,
  );
  const outputs = await planOutputPaths(cfg.out, names);

  const tempDir = await mkdtemp(join(tmpdir(), 'xgif-'));
  try {
    for (let i = 0; i < selected.length; i++) {
      const { gif, tweetIndex } = selected[i];
      const outPath = outputs[i];
      const sourcePath = join(tempDir, `source_${tweetIndex}.mp4`);

      emit({ type: 'download', index: i + 1, total: selected.length, url: gif.url });
      const bytes = await fetchMedia(gif.url, fetchImpl, cfg.mediaTimeoutMs);
      try {
        await Bun.write(sourcePath, bytes);
      } catch (err) {
        throw new XgifError('IO', 'Could not write the downloaded video to a temporary file.', errorMessage(err));
      }

      emit({ type: 'convert', index: i + 1, total: selected.length, output: outPath });
      let stats: GifStats;
      try {
        stats = await convertToGif({
          input: sourcePath,
          output: outPath,
          width: cfg.width,
          fps: cfg.fps,
          colors: cfg.colors,
          lossy: cfg.lossy,
          tools,
        });
      } catch (err) {
        if (err instanceof XgifError) throw err;
        throw new XgifError('IO', `Could not write "${outPath}".`, errorMessage(err));
      }

      let mp4Path: string | undefined;
      if (cfg.keepMp4) {
        mp4Path = `${outPath.replace(/\.gif$/i, '')}.mp4`;
        try {
          await copyFile(sourcePath, mp4Path);
        } catch (err) {
          throw new XgifError('IO', `Could not save the source video to "${mp4Path}".`, errorMessage(err));
        }
      }

      const output: GifOutput = {
        index: i + 1,
        tweetIndex,
        sourceUrl: gif.url,
        gifPath: outPath,
        bytes: stats.bytes,
        width: stats.width,
        height: stats.height,
        frames: stats.frames,
        targetWidth: stats.targetWidth,
        targetFps: stats.targetFps,
        mp4Bytes: bytes.byteLength,
        mp4Path,
        conversionMs: stats.conversionMs,
        stats,
      };
      result.gifs.push(output);
      emit({ type: 'done', index: i + 1, total: selected.length, output });
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }

  return result;
}

/** Metadata-only lookup for a post (no GIF required, nothing converted). */
export async function inspectPost(rawUrl: string, opts: RunOptions = {}): Promise<TweetInfo> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const ref = await resolveTweetRef(rawUrl, { fetchImpl, timeoutMs });
  return fetchTweetInfo(ref, { fetchImpl, timeoutMs });
}
