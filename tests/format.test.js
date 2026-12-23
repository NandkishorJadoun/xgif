import { describe, expect, test } from 'bun:test';
import {
  DEFAULTS,
  buildGifFilter,
  computeTargets,
  humanBytes,
  inspectGif,
  outputFilename,
  parseFfmpegProbe,
} from '../src/format.js';

describe('DEFAULTS', () => {
  test('are the documented conservative defaults', () => {
    expect(DEFAULTS).toEqual({ width: 480, fps: 20, colors: 256, lossy: 120 });
    expect(Object.isFrozen(DEFAULTS)).toBe(true);
  });
});

describe('humanBytes', () => {
  test('formats bytes, KB, MB and GB', () => {
    expect(humanBytes(0)).toBe('0 B');
    expect(humanBytes(512)).toBe('512 B');
    expect(humanBytes(1023)).toBe('1023 B');
    expect(humanBytes(1024)).toBe('1.00 KB');
    expect(humanBytes(1536)).toBe('1.50 KB');
    expect(humanBytes(10 * 1024)).toBe('10.0 KB');
    expect(humanBytes(100 * 1024)).toBe('100 KB');
    expect(humanBytes(1048576)).toBe('1.00 MB');
    expect(humanBytes(1328042)).toBe('1.27 MB');
    expect(humanBytes(5 * 1024 ** 3)).toBe('5.00 GB');
  });

  test('returns ? for invalid input', () => {
    expect(humanBytes(-1)).toBe('?');
    expect(humanBytes(NaN)).toBe('?');
    expect(humanBytes(undefined)).toBe('?');
  });
});

describe('computeTargets', () => {
  test('never upscales a smaller source (400x400 @ 11.98 fps with 480/20 caps)', () => {
    expect(computeTargets({ width: 400, height: 400, fps: 11.98 }, { width: 480, fps: 20 })).toEqual({
      targetWidth: 400,
      targetFps: 11.98,
      shouldScale: false,
    });
  });

  test('downscales a wide source and keeps its lower frame rate', () => {
    expect(computeTargets({ width: 1280, height: 578, fps: 10 }, { width: 480, fps: 20 })).toEqual({
      targetWidth: 480,
      targetFps: 10,
      shouldScale: true,
    });
  });

  test('caps frame rate when the source is faster than the limit', () => {
    expect(computeTargets({ width: 600, height: 600, fps: 30 }, { width: 480, fps: 12 })).toEqual({
      targetWidth: 480,
      targetFps: 12,
      shouldScale: true,
    });
  });

  test('0 means "keep original" for width and fps', () => {
    expect(computeTargets({ width: 720, height: 480, fps: 24 }, { width: 0, fps: 0 })).toEqual({
      targetWidth: 720,
      targetFps: 24,
      shouldScale: false,
    });
    expect(computeTargets({ width: 720, height: 480, fps: 24 }, { width: 0, fps: 15 })).toEqual({
      targetWidth: 720,
      targetFps: 15,
      shouldScale: false,
    });
    expect(computeTargets({ width: 300, height: 200, fps: 15 }, { width: 480, fps: 0 })).toEqual({
      targetWidth: 300,
      targetFps: 15,
      shouldScale: false,
    });
  });

  test('falls back when the probe did not report a usable frame rate', () => {
    expect(computeTargets({ width: 400, height: 400, fps: 0 }, { width: 480, fps: 20 })).toEqual({
      targetWidth: 400,
      targetFps: 20,
      shouldScale: false,
    });
    expect(computeTargets({ width: 400, height: 400, fps: 0 }, { width: 480, fps: 0 })).toEqual({
      targetWidth: 400,
      targetFps: 15,
      shouldScale: false,
    });
    // absurd probe values (e.g. a 1000 fps timebase misread) are ignored
    expect(computeTargets({ width: 400, height: 400, fps: 900 }, { width: 480, fps: 20 })).toEqual({
      targetWidth: 400,
      targetFps: 20,
      shouldScale: false,
    });
  });

  test('applies defaults when options are omitted', () => {
    expect(computeTargets({ width: 1000, height: 500, fps: 30 })).toEqual({
      targetWidth: 480,
      targetFps: 20,
      shouldScale: true,
    });
  });
});

describe('buildGifFilter', () => {
  test('starts with a labelled input and omits scale when not needed', () => {
    const filter = buildGifFilter({ targetFps: 11.98, targetWidth: 400, shouldScale: false });
    expect(filter.startsWith('[0:v]fps=11.98,split[s0][s1];')).toBe(true);
    expect(filter).not.toMatch(/[,;]scale=/);
    expect(filter).toContain('[s0]palettegen=max_colors=256:stats_mode=diff:reserve_transparent=0[p]');
    expect(filter).toContain('[s1][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle');
  });

  test('adds a Lanczos scale down to the floored target width', () => {
    const filter = buildGifFilter({ targetFps: 20, targetWidth: 479.9, shouldScale: true, colors: 128 });
    expect(filter).toContain('[0:v]fps=20,scale=479:-2:flags=lanczos,split[s0][s1];');
    expect(filter).toContain('palettegen=max_colors=128:');
  });

  test('clamps palette size to 2..256 and rounds fps', () => {
    expect(buildGifFilter({ targetFps: 11.9765, targetWidth: 400, shouldScale: false, colors: 1 })).toContain(
      'fps=11.977,',
    );
    expect(buildGifFilter({ targetFps: 10, targetWidth: 400, shouldScale: false, colors: 1 })).toContain(
      'max_colors=2:',
    );
    expect(buildGifFilter({ targetFps: 10, targetWidth: 400, shouldScale: false, colors: 999 })).toContain(
      'max_colors=256:',
    );
  });
});

describe('parseFfmpegProbe', () => {
  const goodLogs = [
    'ffmpeg version 5.1.4 Copyright (c) 2000-2023 the FFmpeg developers',
    'Input #0, mov,mp4,m4a,3gp,3g2,mj2, from \'xgif-input.mp4\':',
    '  Metadata:',
    '    major_brand     : mp42',
    '  Duration: 00:00:05.00, start: 0.000000, bitrate: 102 kb/s',
    '  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 400x400 [SAR 1:1 DAR 1:1], 369 kb/s, 11.98 fps, 11.98 tbr, 11500 tbn (default)',
    '    Metadata:',
    '      handler_name    : Twitter-vork muxer',
    'At least one output file must be specified',
  ];

  test('extracts dimensions, fps and duration from ffmpeg -i logs', () => {
    expect(parseFfmpegProbe(goodLogs)).toEqual({ width: 400, height: 400, fps: 11.98, durationSec: 5 });
  });

  test('accepts a single string as well as an array of lines', () => {
    expect(parseFfmpegProbe(goodLogs.join('\n'))).toEqual({
      width: 400,
      height: 400,
      fps: 11.98,
      durationSec: 5,
    });
  });

  test('handles wide clips, hours and missing duration/fps', () => {
    const line =
      '  Stream #0:0(und): Video: h264 (Main), yuv420p, 1280x578, 10 fps, 10 tbr, 1000 tbn, 20 tbc (default)';
    expect(parseFfmpegProbe([line])).toEqual({ width: 1280, height: 578, fps: 10, durationSec: 0 });
    expect(parseFfmpegProbe(['Duration: 01:02:03.50, start: 0', line])).toEqual({
      width: 1280,
      height: 578,
      fps: 10,
      durationSec: 3723.5,
    });
    const noFps = '  Stream #0:0: Video: h264, yuv420p, 640x360, 300 kb/s (default)';
    expect(parseFfmpegProbe([noFps])).toEqual({ width: 640, height: 360, fps: 0, durationSec: 0 });
  });

  test('ignores audio-only input and hex literals', () => {
    expect(parseFfmpegProbe([])).toBeNull();
    expect(parseFfmpegProbe(['  Stream #0:0: Audio: aac (LC), 44100 Hz, stereo, fltp, 128 kb/s'])).toBeNull();
    expect(
      parseFfmpegProbe(['  Stream #0:0: Video: h264 (avc1 / 0x31637661), yuv420p, 0x2000x0x100, 5 fps']),
    ).toBeNull();
  });
});

describe('outputFilename', () => {
  test('is <author>_<id>.gif', () => {
    expect(outputFilename('troyyixq', '2135347767434502449')).toBe('troyyixq_2135347767434502449.gif');
  });

  test('appends the index only when the post has several GIFs', () => {
    expect(outputFilename('alice', '42', { tweetIndex: 2, total: 3 })).toBe('alice_42_2.gif');
    expect(outputFilename('alice', '42', { tweetIndex: 1, total: 1 })).toBe('alice_42.gif');
    expect(outputFilename('alice', '42', { tweetIndex: 1, total: 2 })).toBe('alice_42_1.gif');
  });

  test('sanitizes odd handles and falls back when missing', () => {
    expect(outputFilename('a-b c!', '42')).toBe('a_b_c__42.gif');
    expect(outputFilename('', '42')).toBe('x_42.gif');
    expect(outputFilename(undefined, '42')).toBe('x_42.gif');
  });
});

/** Build a tiny structurally-valid GIF with the given frames to exercise the parser. */
function makeGif({ width = 400, height = 400, frames = 1, withGct = true, withExtensions = true } = {}) {
  const bytes = [];
  const push = (...values) => bytes.push(...values);
  const pushU16 = (value) => push(value & 0xff, (value >> 8) & 0xff);
  const pushAscii = (text) => bytes.push(...[...text].map((ch) => ch.charCodeAt(0)));

  pushAscii('GIF89a');
  pushU16(width);
  pushU16(height);
  push(withGct ? 0x80 : 0x00, 0, 0);
  if (withGct) push(0, 0, 0, 255, 255, 255);

  if (withExtensions) {
    // graphic control extension: 0x21 0xF9, sub-block of 4 bytes, terminator
    push(0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00);
  }

  for (let i = 0; i < frames; i++) {
    push(0x2c);
    pushU16(0);
    pushU16(0);
    pushU16(width);
    pushU16(height);
    push(0x00); // no local color table
    push(0x02); // LZW minimum code size
    push(0x02, 0x44, 0x01, 0x00); // one data sub-block + terminator
  }
  push(0x3b);
  return new Uint8Array(bytes);
}

describe('inspectGif', () => {
  test('reads canvas size and frame count', () => {
    expect(inspectGif(makeGif({ width: 400, height: 400, frames: 60 }))).toEqual({
      width: 400,
      height: 400,
      frames: 60,
    });
    expect(inspectGif(makeGif({ width: 480, height: 270, frames: 1, withGct: false }))).toEqual({
      width: 480,
      height: 270,
      frames: 1,
    });
    expect(inspectGif(makeGif({ width: 64, height: 64, frames: 3, withExtensions: false }))).toEqual({
      width: 64,
      height: 64,
      frames: 3,
    });
  });

  test('returns null for non-GIF or truncated data', () => {
    expect(inspectGif(new Uint8Array())).toBeNull();
    expect(inspectGif(new TextEncoder().encode('not a gif at all'))).toBeNull();
    expect(inspectGif(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBeNull();
    expect(inspectGif(makeGif().subarray(0, 20))).toBeNull();
  });
});
