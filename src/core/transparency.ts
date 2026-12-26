import type { PixelBuffer, RGB } from './types';

/**
 * Makes every pixel of exactly this color fully transparent. Matching the color rather than a
 * palette index also covers duplicate inks and video frames, which carry no indices.
 */
export function knockOutColor(source: PixelBuffer, color: RGB): PixelBuffer {
  const data = new Uint8ClampedArray(source.data);
  const { r, g, b } = color;
  for (let p = 0; p < data.length; p += 4) {
    if (data[p] === r && data[p + 1] === g && data[p + 2] === b) data[p + 3] = 0;
  }
  return { width: source.width, height: source.height, data };
}
