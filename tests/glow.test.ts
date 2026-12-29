import { describe, expect, it } from 'vitest';
import { GLOW_SCALE, glowLayer, lightestInk, stillGlowScale } from '../src/core/glow';
import type { PixelBuffer, RGB } from '../src/core/types';

const DARK: RGB = { r: 5, g: 0, b: 40 };
const LIGHT: RGB = { r: 255, g: 230, b: 70 };

function picture(size: number, lit: [x: number, y: number][]): PixelBuffer {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) data.set([DARK.r, DARK.g, DARK.b, 255], i * 4);
  for (const [x, y] of lit) data.set([LIGHT.r, LIGHT.g, LIGHT.b, 255], (y * size + x) * 4);
  return { width: size, height: size, data };
}

const alphaAt = ({ width, data }: PixelBuffer, x: number, y: number) => data[(y * width + x) * 4 + 3]!;

describe('glow', () => {
  it('picks the lightest ink wherever it sits in the palette', () => {
    expect(lightestInk([DARK, LIGHT, { r: 255, g: 60, b: 30 }])).toBe(LIGHT);
    expect(() => lightestInk([])).toThrow(RangeError);
  });

  it('gives no light when the ink is absent', () => {
    const layer = glowLayer(picture(16, []), LIGHT);
    expect(layer.data.every((v, i) => i % 4 !== 3 || v === 0)).toBe(true);
  });

  it('spreads evenly in all directions and fades with distance', () => {
    const layer = glowLayer(picture(41, [[20, 20]]), LIGHT);
    for (const d of [1, 2, 4]) {
      const right = alphaAt(layer, 20 + d, 20);
      expect(alphaAt(layer, 20 - d, 20)).toBe(right);
      expect(alphaAt(layer, 20, 20 + d)).toBe(right);
      expect(alphaAt(layer, 20, 20 - d)).toBe(right);
    }
    expect(alphaAt(layer, 20, 20)).toBeGreaterThan(alphaAt(layer, 22, 20));
    expect(alphaAt(layer, 40, 40)).toBe(0);
  });

  it('is strongest where the ink is solid, and fades towards the picture edge', () => {
    const all = Array.from({ length: 24 * 24 }, (_, i): [number, number] => [i % 24, Math.floor(i / 24)]);
    const layer = glowLayer(picture(24, all), LIGHT);
    expect(alphaAt(layer, 12, 12)).toBe(255);
    expect(alphaAt(layer, 0, 0)).toBeLessThan(alphaAt(layer, 12, 12));
  });

  it('handles pictures smaller than its reach and leaves them untouched', () => {
    const tiny = picture(2, [[0, 0]]);
    const before = Array.from(tiny.data);
    expect(glowLayer(tiny, LIGHT).data).toHaveLength(16);
    expect(Array.from(tiny.data)).toEqual(before);
  });

  it('takes on the color a layer gave the ink', () => {
    const dithered = picture(21, [[10, 10]]);
    const tinted = picture(21, []);
    tinted.data.set([200, 40, 40, 255], (10 * 21 + 10) * 4);
    const layer = glowLayer(dithered, LIGHT, tinted);
    const at = (10 * 21 + 12) * 4;
    expect(Array.from(layer.data.slice(at, at + 3))).toEqual([200, 40, 40]);
    expect(alphaAt(layer, 12, 10)).toBe(alphaAt(glowLayer(dithered, LIGHT), 12, 10));
  });

  it('gives no light from an ink that was made transparent', () => {
    const dithered = picture(21, [[10, 10]]);
    const cut = picture(21, []);
    cut.data[(10 * 21 + 10) * 4 + 3] = 0;
    expect(alphaAt(glowLayer(dithered, LIGHT, cut), 11, 10)).toBe(0);
  });

  it('enlarges large stills less', () => {
    expect(stillGlowScale(320, 180)).toBe(GLOW_SCALE);
    expect(stillGlowScale(960, 720)).toBe(2);
    expect(stillGlowScale(4000, 100)).toBe(1);
    expect(stillGlowScale(320, 180, 720)).toBe(2);
  });
});
