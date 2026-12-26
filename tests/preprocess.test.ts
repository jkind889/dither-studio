import { describe, expect, it } from 'vitest';
import { preprocessBuffer } from '../src/core/preprocess';
import type { PixelBuffer, PreprocessOptions } from '../src/core/types';

const source: PixelBuffer = {
  width: 64,
  height: 16,
  data: Uint8ClampedArray.from({ length: 64 * 16 * 4 }, (_, i) => (i * 73 + (i >> 5) * 29) % 256),
};

/** The same image with every pixel doubled, which averages back to exactly `source`. */
const doubled: PixelBuffer = {
  width: 128,
  height: 32,
  data: Uint8ClampedArray.from({ length: 128 * 32 * 4 }, (_, i) => {
    const pixel = i >> 2;
    const x = (pixel % 128) >> 1;
    const y = Math.floor(pixel / 128) >> 1;
    return source.data[(y * 64 + x) * 4 + (i % 4)]!;
  }),
};

describe('preprocessBuffer at full size', () => {
  it.each<Partial<PreprocessOptions>>([
    {},
    { contrast: 8 },
    { brightness: -40, contrast: 60 },
    { gamma: 2.2 },
    { gamma: 0.4, brightness: 30 },
    { grayscale: true, contrast: -50, gamma: 1.4 },
  ])('matches the averaged path exactly with %o', (patch) => {
    const options = { brightness: 0, contrast: 0, gamma: 1, grayscale: false, ...patch };
    expect(preprocessBuffer(source, { ...options, pixelScale: 1 })).toEqual(
      preprocessBuffer(doubled, { ...options, pixelScale: 2 }),
    );
  });
});
