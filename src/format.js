/**
 * Pure helpers shared by the UI, the conversion pipeline and the tests.
 * Nothing here touches the DOM, the network or WebAssembly.
 */

export const DEFAULTS = Object.freeze({
  /** Max GIF width in px; 0 keeps the source width. Never upscales. */
  width: 480,
  /** Max GIF frame rate; 0 keeps the source frame rate. Never upsamples. */
  fps: 20,
  /** Palette size, 2–256. */
  colors: 256,
  /** gifsicle --lossy level; 0 disables lossy optimization. */
  lossy: 120,
});

export function humanBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '?';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unit]}`;
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

/**
 * Decide the output width and frame rate.
 * Caps are applied only downwards: a 400 px / 12 fps GIF stays 400 px / 12 fps
 * even with the default 480 px / 20 fps limits, and `width: 0` / `fps: 0`
 * mean "keep the original".
 */
export function computeTargets(source, options = {}) {
  const sourceWidth = Number(source?.width) || 0;
  const sourceFps = Number(source?.fps) || 0;
  const maxWidth = Math.max(0, Math.floor(Number(options.width ?? DEFAULTS.width) || 0));
  const maxFps = Math.max(0, Number(options.fps ?? DEFAULTS.fps) || 0);

  const targetWidth = maxWidth > 0 ? Math.min(sourceWidth, maxWidth) : sourceWidth;
  const shouldScale = targetWidth > 0 && targetWidth < sourceWidth;

  const effectiveSourceFps = sourceFps > 0 && sourceFps <= 240 ? sourceFps : maxFps > 0 ? maxFps : 15;
  const targetFps = maxFps > 0 ? Math.min(maxFps, effectiveSourceFps) : effectiveSourceFps;

  return { targetWidth, targetFps: round3(targetFps), shouldScale };
}

/**
 * The ffmpeg filter graph that turns the source video into a palette-optimized GIF:
 *   1. cap the frame rate and (optionally) downscale with Lanczos;
 *   2. build ONE global palette for the whole clip (palettegen, stats_mode=diff);
 *   3. map every frame onto that palette with ordered dithering and rectangle diffs.
 * `[0:v]` is spelled out because ffmpeg 5 (used by ffmpeg.wasm) requires a
 * labelled input for filter_complex.
 */
export function buildGifFilter({ targetFps, targetWidth, shouldScale, colors = DEFAULTS.colors }) {
  const chain = [`fps=${round3(targetFps)}`];
  if (shouldScale) chain.push(`scale=${Math.floor(targetWidth)}:-2:flags=lanczos`);
  const paletteColors = Math.min(256, Math.max(2, Math.round(colors)));
  return (
    `[0:v]${chain.join(',')},split[s0][s1];` +
    `[s0]palettegen=max_colors=${paletteColors}:stats_mode=diff:reserve_transparent=0[p];` +
    `[s1][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`
  );
}

/**
 * Pull the first video stream's size, frame rate and clip duration out of
 * `ffmpeg -i input.mp4` log lines (ffmpeg.wasm has no ffprobe). Returns null
 * when no video stream description is found.
 */
export function parseFfmpegProbe(logs) {
  const text = Array.isArray(logs) ? logs.join('\n') : String(logs ?? '');
  const videoLine = text.split('\n').find((line) => /Stream #0:\d+.*Video:/.test(line));
  if (!videoLine) return null;

  // Strip standalone hex literals like 0x31637661 so they can't be mistaken for
  // dimensions. The word boundaries matter: without them "400x400" would lose
  // its "0x400" tail (widths ending in 0 are common: 400, 640, 1280, …).
  const cleaned = videoLine.replace(/\b0x[0-9a-f]+\b/gi, ' ');
  const dims = cleaned.match(/(\d{2,5})x(\d{2,5})/);
  if (!dims) return null;

  const fpsMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*fps\b/);
  const durationMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const durationSec = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : 0;

  return {
    width: Number(dims[1]),
    height: Number(dims[2]),
    fps: fpsMatch ? Number(fpsMatch[1]) : 0,
    durationSec: Number.isFinite(durationSec) ? round3(durationSec) : 0,
  };
}

/** `<author>_<post id>.gif`, with `_<n>` appended when the post has several GIFs. */
export function outputFilename(screenName, tweetId, { tweetIndex = 1, total = 1 } = {}) {
  const author = String(screenName || 'x').replace(/[^A-Za-z0-9_]/g, '_') || 'x';
  const suffix = total > 1 ? `_${tweetIndex}` : '';
  return `${author}_${tweetId}${suffix}.gif`;
}

/**
 * Walk a GIF file's block structure to read its canvas size and frame count.
 * Returns null when the bytes are not a GIF.
 */
export function inspectGif(input) {
  const data = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (data.length < 13) return null;

  const signature = String.fromCharCode(...data.subarray(0, 6));
  if (signature !== 'GIF87a' && signature !== 'GIF89a') return null;

  const width = data[6] | (data[7] << 8);
  const height = data[8] | (data[9] << 8);
  const packed = data[10];
  let pos = 13;
  if (packed & 0x80) pos += 3 * (1 << ((packed & 0x07) + 1)); // global color table

  let frames = 0;
  const skipSubBlocks = () => {
    while (pos < data.length) {
      const length = data[pos++];
      if (length === 0) break;
      pos += length;
    }
  };

  while (pos < data.length) {
    const block = data[pos++];
    if (block === 0x3b) break; // trailer
    if (block === 0x21) {
      // extension: label byte + data sub-blocks
      pos++;
      skipSubBlocks();
    } else if (block === 0x2c) {
      // image descriptor: 9 bytes, optional local color table, LZW size, data
      if (pos + 9 > data.length) break;
      const imagePacked = data[pos + 8];
      pos += 9;
      if (imagePacked & 0x80) pos += 3 * (1 << ((imagePacked & 0x07) + 1));
      pos++; // LZW minimum code size
      skipSubBlocks();
      frames++;
    } else {
      break; // unknown block: leave it to a decoder to complain
    }
  }

  if (!width || !height || !frames) return null;
  return { width, height, frames };
}
