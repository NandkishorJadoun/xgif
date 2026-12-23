import { XgifError, errorMessage, isXgifError } from './errors.js';
import { parsePostLink } from './xurl.js';
import { fetchTweet } from './providers.js';
import { convertToGif } from './ffmpeg.js';
import { optimizeGif } from './gifsicle.js';
import { DEFAULTS, inspectGif, outputFilename } from './format.js';

/**
 * The whole pipeline, in the browser tab:
 *
 *   parse link -> look up metadata (FxTwitter) -> pick GIF's MP4 ->
 *   download MP4 (video.twimg.com, no referrer) -> ffmpeg.wasm makes a
 *   palette-optimized GIF -> gifsicle.wasm shrinks it further -> bytes.
 *
 * Progress is reported through `onEvent({ type, ...data })`.
 */

const DOWNLOAD_TIMEOUT_MS = 45_000;
const DOWNLOAD_ATTEMPTS = 2;

function intOption(name, value, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new XgifError(
      'BAD_OPTIONS',
      `“${name}” must be a whole number from ${min} to ${max}.`,
      `Received ${JSON.stringify(value)}.`,
    );
  }
  return n;
}

function fpsOption(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 120) {
    throw new XgifError('BAD_OPTIONS', '“fps” must be a number from 0 to 120.', `Received ${JSON.stringify(value)}.`);
  }
  return Math.round(n * 1000) / 1000;
}

/** Fill in defaults and validate every option before touching the network. */
export function normalizeOptions(options = {}) {
  return {
    width: intOption('width', options.width ?? DEFAULTS.width, 0, 4096),
    fps: fpsOption(options.fps ?? DEFAULTS.fps),
    colors: intOption('colors', options.colors ?? DEFAULTS.colors, 2, 256),
    lossy: intOption('lossy', options.lossy ?? DEFAULTS.lossy, 0, 500),
    index: intOption('index', options.index ?? 1, 1, 100),
  };
}

function noGifError(tweet) {
  const others = tweet.otherMedia ?? [];
  let message = 'That post does not contain a GIF.';
  let details;
  if (others.includes('video')) {
    message = 'That post contains a video, not a native GIF. xgif only converts native X GIFs.';
  } else if (others.includes('photo')) {
    message = 'That post contains a photo, not a GIF. xgif only converts native X GIFs.';
  } else if (others.some((kind) => String(kind).startsWith('unusable-gif'))) {
    message = 'That post has a GIF, but no downloadable MP4 variant was offered for it.';
    details = others.filter((kind) => String(kind).startsWith('unusable-gif')).join('; ');
  } else if (others.length) {
    details = `Media found: ${others.join(', ')}.`;
  }
  return new XgifError('NO_GIF', message, details);
}

function pickGif(tweet, index) {
  if (!tweet.gifs.length) throw noGifError(tweet);
  if (index > tweet.gifs.length) {
    const count = tweet.gifs.length;
    throw new XgifError(
      'NO_GIF',
      `That post has ${count} GIF${count === 1 ? '' : 's'}, but you asked for GIF #${index}.`,
      `Use a GIF number between 1 and ${count}.`,
    );
  }
  return tweet.gifs[index - 1];
}

/** Thrown by downloadOnce; `retryable` marks transient failures worth one more try. */
class DownloadError extends Error {
  constructor(message, detail, retryable) {
    super(message);
    this.name = 'DownloadError';
    this.detail = detail;
    this.retryable = retryable;
  }
}

async function downloadOnce(url, emit) {
  let res;
  try {
    res = await fetch(url, {
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch (err) {
    throw new DownloadError(
      'Could not reach X’s video server to download the GIF’s video.',
      errorMessage(err),
      true,
    );
  }

  if (!res.ok) {
    const retryable = res.status >= 500 || res.status === 429;
    throw new DownloadError(
      `Could not download the GIF’s video from X (HTTP ${res.status}).`,
      `${url} → HTTP ${res.status}`,
      retryable,
    );
  }

  const total = Number(res.headers.get('content-length')) || 0;
  try {
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      const chunks = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.length) continue;
        chunks.push(value);
        loaded += value.length;
        emit('download-progress', { loaded, total });
      }
      if (!loaded) throw new DownloadError('The downloaded video file was empty.', url, false);
      const bytes = new Uint8Array(loaded);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      return bytes;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.length) throw new DownloadError('The downloaded video file was empty.', url, false);
    emit('download-progress', { loaded: bytes.length, total: total || bytes.length });
    return bytes;
  } catch (err) {
    if (err instanceof DownloadError) throw err;
    throw new DownloadError(
      'The download of the GIF’s video was interrupted.',
      errorMessage(err),
      true,
    );
  }
}

async function downloadMp4(url, emit) {
  let lastError = null;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
    try {
      const bytes = await downloadOnce(url, emit);
      emit('download-done', { bytes: bytes.length });
      return bytes;
    } catch (err) {
      lastError = err;
      if (!(err instanceof DownloadError) || !err.retryable || attempt === DOWNLOAD_ATTEMPTS) break;
      // brief pause before the single retry
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
  if (lastError instanceof DownloadError) {
    throw new XgifError('DOWNLOAD', lastError.message, lastError.detail);
  }
  throw new XgifError('DOWNLOAD', 'Could not download the GIF’s video from X.', errorMessage(lastError));
}

function clamp01(value) {
  return Math.min(1, Math.max(0, Number(value) || 0));
}

/**
 * Convert the GIF attached to an X post into optimized GIF bytes.
 *
 * @param {string} postUrl  X/Twitter post link (or bare status id)
 * @param {{width?: number, fps?: number, colors?: number, lossy?: number, index?: number}} [options]
 * @param {{onEvent?: (event: {type: string}) => void}} [hooks]
 * @returns {Promise<object>} result with gifBytes + stats
 */
export async function generateGif(postUrl, options = {}, hooks = {}) {
  const { onEvent } = hooks;
  const emit = (type, data = {}) => {
    if (typeof onEvent !== 'function') return;
    try {
      onEvent({ type, ...data });
    } catch {
      /* a UI callback must never break the pipeline */
    }
  };

  const started = performance.now();
  const opts = normalizeOptions(options);
  const ref = parsePostLink(postUrl);

  // --- 1. metadata
  emit('lookup', { id: ref.id });
  const tweet = await fetchTweet(ref.id, { username: ref.username });
  emit('tweet', { tweet });
  const gif = pickGif(tweet, opts.index);

  // --- 2. MP4 download
  const mp4 = await downloadMp4(gif.url, emit);
  // Read the size now: ffmpeg.writeFile() transfers the buffer to its worker,
  // which detaches this Uint8Array (its .length becomes 0 afterwards).
  const sourceBytes = mp4.length;

  // --- 3. ffmpeg.wasm conversion
  let converted;
  try {
    converted = await convertToGif({
      mp4,
      width: opts.width,
      fps: opts.fps,
      colors: opts.colors,
      onLoading: () => emit('converter-loading'),
      onProgress: (event) => emit('convert-progress', { progress: clamp01(event?.progress) }),
    });
  } catch (err) {
    if (isXgifError(err)) throw err;
    throw new XgifError('CONVERT', 'The in-browser conversion failed.', errorMessage(err));
  }
  const { rawGif, probe, targets, conversionMs } = converted;

  // --- 4. gifsicle.wasm optimization (falls back to the raw ffmpeg GIF)
  let gifBytes = rawGif;
  let optimizer = 'ffmpeg-only';
  let warning;
  emit('optimize', { bytes: rawGif.length });
  try {
    const optimized = await optimizeGif(rawGif, { lossy: opts.lossy });
    if (!inspectGif(optimized)) {
      throw new XgifError('OPTIMIZE', 'gifsicle produced an invalid GIF.');
    }
    if (optimized.length <= rawGif.length) {
      gifBytes = optimized;
      optimizer = 'gifsicle';
    } else {
      warning = `gifsicle’s output was larger than ffmpeg’s (${optimized.length} vs ${rawGif.length} bytes), so the smaller one was kept.`;
      emit('optimize-skipped', { warning });
    }
  } catch (err) {
    const rawReason = String(isXgifError(err) && err.details ? err.details : errorMessage(err))
      .replace(/\s+/g, ' ')
      .trim();
    const reason = rawReason.length > 180 ? `${rawReason.slice(0, 177)}…` : rawReason;
    warning = `The gifsicle optimizer could not run in this browser (${reason}), so the larger ffmpeg-only GIF is shown.`;
    emit('optimize-skipped', { warning });
  }

  // --- 5. stats + result
  const info = inspectGif(gifBytes) ?? inspectGif(rawGif);
  const result = {
    tweet,
    gif,
    filename: outputFilename(tweet.screenName, tweet.id, {
      tweetIndex: opts.index,
      total: tweet.gifs.length,
    }),
    gifBytes,
    rawBytes: rawGif.length,
    bytes: gifBytes.length,
    width: info?.width ?? targets.targetWidth,
    height: info?.height ?? Math.round((targets.targetWidth * probe.height) / Math.max(1, probe.width)),
    frames: info?.frames ?? 0,
    sourceWidth: probe.width,
    sourceHeight: probe.height,
    sourceFps: probe.fps,
    sourceDurationSec: probe.durationSec,
    sourceBytes,
    targetWidth: targets.targetWidth,
    targetFps: targets.targetFps,
    colors: opts.colors,
    lossy: opts.lossy,
    optimizer,
    warning,
    conversionMs,
    elapsedMs: Math.round(performance.now() - started),
  };
  emit('done', { result });
  return result;
}
