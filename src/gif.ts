import { mkdtemp, mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { XgifError, errorMessage } from './errors.ts';

export interface ToolPaths {
  ffmpeg: string;
  ffprobe: string;
  gifsicle: string;
}

export interface VideoProbe {
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  codec?: string;
  frames?: number;
  bytes: number;
}

export interface GifStats {
  /** Output GIF properties. */
  width: number;
  height: number;
  frames: number;
  bytes: number;
  /** Source MP4 properties. */
  sourceWidth: number;
  sourceHeight: number;
  sourceFps: number;
  sourceDurationSec: number;
  sourceBytes: number;
  /** Settings actually used. */
  targetWidth: number;
  targetFps: number;
  colors: number;
  lossy: number;
  conversionMs: number;
}

export interface ConvertOptions {
  input: string;
  output: string;
  /** Max output width in px; 0 = keep the source width. Never upscales. */
  width?: number;
  /** Max output frame rate; 0 = keep the source frame rate. Never upsamples. */
  fps?: number;
  /** Palette size, 2–256. */
  colors?: number;
  /** gifsicle --lossy level; 0 disables lossy compression. */
  lossy?: number;
  tools?: ToolPaths;
}

interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

async function exec(cmd: string, args: string[]): Promise<ExecResult> {
  try {
    const proc = Bun.spawn([cmd, ...args], { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  } catch (err) {
    throw new XgifError('CONVERT', `Could not run ${cmd}.`, errorMessage(err));
  }
}

function tail(text: string, max = 1200): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `…${trimmed.slice(-max)}` : trimmed;
}

/** Locate ffmpeg, ffprobe and gifsicle, or throw a helpful DEPENDENCY error. */
export function findTools(): ToolPaths {
  const paths: ToolPaths = {
    ffmpeg: Bun.which('ffmpeg') ?? '',
    ffprobe: Bun.which('ffprobe') ?? '',
    gifsicle: Bun.which('gifsicle') ?? '',
  };
  const missing = Object.entries(paths)
    .filter(([, p]) => !p)
    .map(([name]) => name);
  if (missing.length) {
    throw new XgifError(
      'DEPENDENCY',
      `Missing required tool${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.`,
      'Install them with: sudo apt-get install -y ffmpeg gifsicle  (macOS: brew install ffmpeg gifsicle)',
    );
  }
  return paths;
}

function parseFraction(value: unknown): number {
  if (typeof value !== 'string' || !value) return 0;
  const [num, den] = value.split('/').map(Number);
  if (den === undefined) return Number.isFinite(num) ? num : 0;
  if (!den || !Number.isFinite(num) || !Number.isFinite(den)) return 0;
  return num / den;
}

function roundFps(fps: number): number {
  return Math.round(fps * 1000) / 1000;
}

function formatFps(fps: number): string {
  return String(Math.round(fps * 1000) / 1000);
}

/** Read the first video stream's properties with ffprobe. */
export async function probeVideo(input: string, tools?: ToolPaths): Promise<VideoProbe> {
  const t = tools ?? findTools();
  const { exitCode, stdout, stderr } = await exec(t.ffprobe, [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=codec_name,width,height,r_frame_rate,avg_frame_rate,nb_frames,duration:format=duration,size',
    '-of',
    'json',
    input,
  ]);
  if (exitCode !== 0) {
    throw new XgifError('CONVERT', 'The downloaded media could not be read as a video.', tail(stderr));
  }

  let parsed: any;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new XgifError('CONVERT', 'ffprobe returned unexpected output.');
  }
  const stream = parsed?.streams?.[0];
  if (!stream || !stream.width || !stream.height) {
    throw new XgifError('CONVERT', 'The downloaded media has no video stream.');
  }

  const avg = parseFraction(stream.avg_frame_rate);
  const raw = parseFraction(stream.r_frame_rate);
  const fps = avg > 0 ? avg : raw > 0 ? raw : 0;
  const duration = Number(stream.duration ?? parsed?.format?.duration ?? 0);
  const bytes = Number(parsed?.format?.size ?? 0);
  const frames = Number(stream.nb_frames);

  return {
    width: Number(stream.width),
    height: Number(stream.height),
    fps: roundFps(fps),
    durationSec: Number.isFinite(duration) ? Math.round(duration * 1000) / 1000 : 0,
    codec: stream.codec_name,
    frames: Number.isFinite(frames) && frames > 0 ? frames : undefined,
    bytes: Number.isFinite(bytes) ? bytes : 0,
  };
}

export interface GifInfo {
  width: number;
  height: number;
  frames: number;
  bytes: number;
}

/** Read logical screen size and frame count from gifsicle --info. */
async function inspectGif(path: string, tools: ToolPaths): Promise<GifInfo> {
  const { exitCode, stdout, stderr } = await exec(tools.gifsicle, ['--info', path]);
  if (exitCode !== 0) {
    throw new XgifError('CONVERT', 'gifsicle could not read the generated GIF.', tail(stderr));
  }
  const screen = stdout.match(/logical screen (\d+)x(\d+)/);
  const frames = stdout.match(/^\*\s+.*?\s+(\d+)\s+images?\s*$/m);
  const bytes = (await stat(path)).size;
  if (!screen || !frames) {
    throw new XgifError('CONVERT', 'Could not parse gifsicle output.');
  }
  return { width: Number(screen[1]), height: Number(screen[2]), frames: Number(frames[1]), bytes };
}

/**
 * Convert a (silent, MP4) X GIF to an optimized looping GIF.
 *
 * Pipeline:
 *   1. ffmpeg: cap fps and width (never upscale), then build a global color
 *      palette from the whole clip (palettegen) and map frames onto it with
 *      ordered dithering (paletteuse). This keeps quality high and compresses
 *      better than ffmpeg's default GIF encoder.
 *   2. gifsicle -O3 --lossy: shrink frame diffs and drop redundant pixels.
 */
export async function convertToGif(opts: ConvertOptions): Promise<GifStats> {
  const tools = opts.tools ?? findTools();
  const width = opts.width ?? 480;
  const fps = opts.fps ?? 20;
  const colors = opts.colors ?? 256;
  const lossy = opts.lossy ?? 120;

  if (!Number.isFinite(width) || width < 0) {
    throw new XgifError('USAGE', 'width must be 0 (original) or a positive number.');
  }
  if (!Number.isFinite(fps) || fps < 0) {
    throw new XgifError('USAGE', 'fps must be 0 (original) or a positive number.');
  }
  if (!Number.isFinite(colors) || colors < 2 || colors > 256) {
    throw new XgifError('USAGE', 'colors must be between 2 and 256.');
  }
  if (!Number.isFinite(lossy) || lossy < 0) {
    throw new XgifError('USAGE', 'lossy must be 0 or a positive number.');
  }

  const started = performance.now();
  const source = await probeVideo(opts.input, tools);

  // Never upscale: keep the source width if it is already small enough.
  const scaleWidth = width > 0 ? Math.min(source.width, Math.floor(width)) : source.width;
  const shouldScale = scaleWidth < source.width;
  const sourceFps = source.fps > 0 && source.fps <= 240 ? source.fps : fps > 0 ? fps : 15;
  const targetFps = fps > 0 ? Math.min(fps, sourceFps) : sourceFps;

  const chain: string[] = [`fps=${formatFps(targetFps)}`];
  if (shouldScale) chain.push(`scale=${scaleWidth}:-2:flags=lanczos`);
  const filter =
    `${chain.join(',')},split[s0][s1];` +
    `[s0]palettegen=max_colors=${Math.round(colors)}:stats_mode=diff:reserve_transparent=0[p];` +
    `[s1][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`;

  await mkdir(dirname(opts.output), { recursive: true });
  const tempDir = await mkdtemp(join(tmpdir(), 'xgif-convert-'));
  const rawGif = join(tempDir, 'raw.gif');

  try {
    const ff = await exec(tools.ffmpeg, [
      '-v',
      'error',
      '-y',
      '-i',
      opts.input,
      '-filter_complex',
      filter,
      '-an',
      '-loop',
      '0',
      rawGif,
    ]);
    if (ff.exitCode !== 0) {
      throw new XgifError('CONVERT', 'ffmpeg failed to convert the video to GIF.', tail(ff.stderr));
    }

    const gifArgs = ['-O3'];
    if (lossy > 0) gifArgs.push(`--lossy=${Math.round(lossy)}`);
    gifArgs.push('--output', opts.output, rawGif);
    const gs = await exec(tools.gifsicle, gifArgs);
    if (gs.exitCode !== 0) {
      throw new XgifError('CONVERT', 'gifsicle failed to optimize the GIF.', tail(gs.stderr));
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }

  const info = await inspectGif(opts.output, tools);
  if (!info.bytes || !info.frames) {
    throw new XgifError('CONVERT', 'The conversion produced an empty GIF.');
  }

  return {
    width: info.width,
    height: info.height,
    frames: info.frames,
    bytes: info.bytes,
    sourceWidth: source.width,
    sourceHeight: source.height,
    sourceFps: source.fps,
    sourceDurationSec: source.durationSec,
    sourceBytes: source.bytes,
    targetWidth: scaleWidth,
    targetFps: roundFps(targetFps),
    colors: Math.round(colors),
    lossy: Math.round(lossy),
    conversionMs: Math.round(performance.now() - started),
  };
}
