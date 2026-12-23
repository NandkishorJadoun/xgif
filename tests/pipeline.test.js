import { describe, expect, test } from 'bun:test';
import { normalizeOptions } from '../src/pipeline.js';
import { DEFAULTS } from '../src/format.js';
import { XgifError } from '../src/errors.js';

describe('normalizeOptions', () => {
  test('fills every option with the defaults', () => {
    expect(normalizeOptions()).toEqual({
      width: DEFAULTS.width,
      fps: DEFAULTS.fps,
      colors: DEFAULTS.colors,
      lossy: DEFAULTS.lossy,
      index: 1,
    });
    expect(normalizeOptions({})).toEqual({
      width: 480,
      fps: 20,
      colors: 256,
      lossy: 120,
      index: 1,
    });
  });

  test('respects explicit values including zeros ("keep original" / no lossy)', () => {
    expect(normalizeOptions({ width: 0, fps: 0, colors: 64, lossy: 0, index: 2 })).toEqual({
      width: 0,
      fps: 0,
      colors: 64,
      lossy: 0,
      index: 2,
    });
    expect(normalizeOptions({ width: '320', fps: '12', colors: '128', lossy: '60', index: '3' })).toEqual({
      width: 320,
      fps: 12,
      colors: 128,
      lossy: 60,
      index: 3,
    });
    expect(normalizeOptions({ fps: 11.5 }).fps).toBe(11.5);
  });

  test('rejects out-of-range or non-integer values with BAD_OPTIONS', () => {
    const bad = [
      { width: -1 },
      { width: 4097 },
      { width: 12.5 },
      { width: 'wide' },
      { width: NaN },
      { fps: -0.1 },
      { fps: 120.5 },
      { fps: Infinity },
      { fps: 'fast' },
      { colors: 1 },
      { colors: 257 },
      { colors: 100.5 },
      { lossy: -1 },
      { lossy: 501 },
      { lossy: 12.5 },
      { index: 0 },
      { index: 1.5 },
      { index: 101 },
    ];
    for (const options of bad) {
      let thrown = null;
      try {
        normalizeOptions(options);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(XgifError);
      expect(thrown.code).toBe('BAD_OPTIONS');
      expect(thrown.message).toMatch(/must be/);
    }
  });

  test('accepts boundary values', () => {
    expect(normalizeOptions({ width: 0, fps: 0, colors: 2, lossy: 0, index: 1 })).toBeTruthy();
    expect(normalizeOptions({ width: 4096, fps: 120, colors: 256, lossy: 500, index: 100 })).toEqual({
      width: 4096,
      fps: 120,
      colors: 256,
      lossy: 500,
      index: 100,
    });
  });
});
