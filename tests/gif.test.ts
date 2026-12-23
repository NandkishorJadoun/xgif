import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertToGif, findTools, probeVideo, type ToolPaths } from '../src/gif.ts';
import { makeSampleMp4 } from './helpers.ts';

let tools: ToolPaths | null = null;
try {
  tools = findTools();
} catch {
  tools = null;
}

const needsTools = test.skipIf(!tools);

describe('gif pipeline (ffmpeg + gifsicle)', () => {
  let dir = '';
  let sample = '';

  beforeAll(async () => {
    if (!tools) return;
    dir = await mkdtemp(join(tmpdir(), 'xgif-gif-test-'));
    sample = join(dir, 'sample.mp4');
    await makeSampleMp4(tools.ffmpeg, sample, { width: 320, height: 180, rate: 30, duration: 1.5 });
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  needsTools('probeVideo reads size, fps and duration', async () => {
    const probe = await probeVideo(sample, tools!);
    expect(probe.width).toBe(320);
    expect(probe.height).toBe(180);
    expect(probe.fps).toBeCloseTo(30, 1);
    expect(probe.durationSec).toBeCloseTo(1.5, 1);
    expect(probe.codec).toBe('h264');
  });

  needsTools('convertToGif caps width and fps, loops forever and writes a real GIF', async () => {
    const output = join(dir, 'capped.gif');
    const stats = await convertToGif({
      input: sample,
      output,
      width: 160,
      fps: 10,
      colors: 64,
      lossy: 40,
      tools: tools!,
    });

    expect(stats.width).toBe(160);
    expect(stats.height).toBe(90);
    expect(stats.targetFps).toBe(10);
    expect(stats.targetWidth).toBe(160);
    expect(stats.frames).toBeGreaterThanOrEqual(13);
    expect(stats.frames).toBeLessThanOrEqual(17);
    expect(stats.bytes).toBeGreaterThan(0);
    expect(stats.sourceWidth).toBe(320);
    expect(stats.sourceHeight).toBe(180);
    expect(stats.sourceBytes).toBeGreaterThan(0);
    expect(stats.conversionMs).toBeGreaterThanOrEqual(0);

    const bytes = new Uint8Array(await readFile(output));
    expect(String.fromCharCode(...bytes.subarray(0, 6))).toBe('GIF89a');
    expect(bytes.byteLength).toBe(stats.bytes);

    const info = Bun.spawnSync([tools!.gifsicle, '--info', output]);
    const text = new TextDecoder().decode(info.stdout);
    expect(text).toContain('loop forever');
    expect(text).toContain('logical screen 160x90');
  });

  needsTools('never upscales a small source', async () => {
    const output = join(dir, 'native.gif');
    const stats = await convertToGif({
      input: sample,
      output,
      width: 9999,
      fps: 100,
      colors: 32,
      lossy: 0,
      tools: tools!,
    });
    expect(stats.width).toBe(320);
    expect(stats.height).toBe(180);
    expect(stats.targetFps).toBeCloseTo(30, 1);
  });

  needsTools('rejects nonsense options before converting', async () => {
    const output = join(dir, 'nope.gif');
    const err = await convertToGif({
      input: sample,
      output,
      colors: 1,
      tools: tools!,
    }).catch((e) => e);
    expect(err.code).toBe('USAGE');
  });
});

test('findTools throws a helpful DEPENDENCY error when a tool is missing', () => {
  // Only meaningful where the tools are absent; otherwise just check the shape.
  try {
    const found = findTools();
    expect(typeof found.ffmpeg).toBe('string');
    expect(typeof found.ffprobe).toBe('string');
    expect(typeof found.gifsicle).toBe('string');
  } catch (err: any) {
    expect(err.code).toBe('DEPENDENCY');
    expect(err.details).toContain('ffmpeg');
  }
});
