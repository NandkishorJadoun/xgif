import { FFmpeg } from '../vendor/ffmpeg/index.js';
import { XgifError, errorMessage } from './errors.js';
import { buildGifFilter, computeTargets, parseFfmpegProbe } from './format.js';

/**
 * ffmpeg.wasm, running in a Web Worker created by the vendored @ffmpeg/ffmpeg
 * wrapper (vendor/ffmpeg/). The ~32 MB wasm core itself is fetched from a CDN
 * the first time the converter is needed; the browser caches it afterwards.
 */
const CORE_VERSION = '0.12.10';
const CORE_BASES = ['https://cdn.jsdelivr.net/npm', 'https://unpkg.com'];

let instance = null;
let loadingPromise = null;
let logs = [];
let progressListener = null;

function tail(text, max = 800) {
  const trimmed = String(text || '').trim();
  return trimmed.length > max ? `…${trimmed.slice(-max)}` : trimmed;
}

async function loadFfmpeg(onLoading) {
  if (instance) return instance;
  onLoading?.();
  if (!loadingPromise) {
    loadingPromise = (async () => {
      let lastError = null;
      for (const base of CORE_BASES) {
        const ffmpeg = new FFmpeg();
        ffmpeg.on('log', ({ message }) => {
          logs.push(message);
          if (logs.length > 600) logs.shift();
        });
        ffmpeg.on('progress', (event) => progressListener?.(event));
        try {
          await ffmpeg.load({
            coreURL: `${base}/@ffmpeg/core@${CORE_VERSION}/dist/esm/ffmpeg-core.js`,
            wasmURL: `${base}/@ffmpeg/core@${CORE_VERSION}/dist/esm/ffmpeg-core.wasm`,
          });
          instance = ffmpeg;
          return ffmpeg;
        } catch (err) {
          lastError = err;
          try {
            ffmpeg.terminate();
          } catch {
            /* ignore */
          }
        }
      }
      throw new XgifError(
        'CONVERTER_LOAD',
        'Could not load the in-browser video converter (ffmpeg.wasm).',
        `Check your connection or content blocker and try again. (${errorMessage(lastError)})`,
      );
    })().catch((err) => {
      loadingPromise = null;
      throw err;
    });
  }
  return loadingPromise;
}

/**
 * Convert an X GIF's MP4 bytes into a palette-optimized GIF, entirely in the browser.
 *
 *   1. probe: run `ffmpeg -i` and parse the stream info from its log output;
 *   2. convert: cap fps/width (never upscale), build one global palette for the
 *      whole clip and map the frames onto it with ordered dithering;
 *   3. return the raw GIF bytes plus the source/target stats.
 *
 * gifsicle lossy optimization happens afterwards in gifsicle.js.
 */
export async function convertToGif({ mp4, width, fps, colors, onLoading, onProgress }) {
  const ffmpeg = await loadFfmpeg(onLoading);
  const input = 'xgif-input.mp4';
  const output = 'xgif-raw.gif';
  const started = performance.now();

  try {
    await ffmpeg.writeFile(input, mp4);

    // --- 1. probe (ffmpeg exits non-zero because there is no output file; that's expected)
    logs = [];
    await ffmpeg.exec(['-i', input]);
    const probe = parseFfmpegProbe(logs);
    if (!probe) {
      throw new XgifError(
        'CONVERT',
        'Could not read the video stream of this GIF.',
        tail(logs.filter((line) => /error|invalid|no such/i.test(line)).join('\n') || logs.slice(-6).join('\n')),
      );
    }

    // --- 2. convert
    const targets = computeTargets(probe, { width, fps });
    const filter = buildGifFilter({ ...targets, colors });
    logs = [];
    progressListener = onProgress ?? null;
    const code = await ffmpeg.exec([
      '-i',
      input,
      '-filter_complex',
      filter,
      '-an',
      '-loop',
      '0',
      output,
    ]);
    progressListener = null;
    if (code !== 0) {
      throw new XgifError('CONVERT', 'ffmpeg could not convert this GIF.', tail(logs.slice(-10).join('\n')));
    }

    const raw = await ffmpeg.readFile(output);
    const rawGif = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    if (!rawGif.length) {
      throw new XgifError('CONVERT', 'The conversion produced an empty GIF.', tail(logs.slice(-10).join('\n')));
    }

    return { rawGif, probe, targets, conversionMs: Math.round(performance.now() - started) };
  } catch (err) {
    if (err instanceof XgifError) throw err;
    throw new XgifError('CONVERT', 'The in-browser conversion failed.', errorMessage(err));
  } finally {
    progressListener = null;
    await ffmpeg.deleteFile(input).catch(() => {});
    await ffmpeg.deleteFile(output).catch(() => {});
  }
}
