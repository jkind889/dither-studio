import { describe, expect, it } from 'vitest';
import {
  applyEnhancements,
  applyUnsharpMask,
  buildSCurveLut,
  MAX_RADIUS,
} from '../src/core/enhance';
import type { PixelBuffer } from '../src/core/types';

type Rgba = [number, number, number, number];

function make(
  width: number,
  height: number,
  pixel: (x: number, y: number) => Rgba,
): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data.set(pixel(i % width, Math.floor(i / width)), i * 4);
  }
  return { width, height, data };
}

const gray = (v: number, a = 255): Rgba => [v, v, v, a];
const red = (b: PixelBuffer, x: number, y: number) => b.data[(y * b.width + x) * 4]!;
const textured = (width: number, height: number) =>
  make(width, height, (x, y) => [
    (x * 37 + y * 11) % 256,
    (x * 5 + y * 71) % 256,
    (x * 91 + y * 3) % 256,
    (x * 13 + y * 29) % 256,
  ]);
const alphas = (b: PixelBuffer) => Array.from(b.data).filter((_, i) => i % 4 === 3);

const RADII = [1, 2, 4, 9];
const STRENGTHS = [-1, -0.75, -0.5, -0.1, 0, 0.1, 0.5, 0.75, 1];

describe('neutral options', () => {
  it.each([
    { sharpenAmount: 0 },
    { sharpenAmount: 0, sCurve: 0 },
    { sharpenAmount: 0, sharpenRadius: 4, sCurve: 0 },
    { sharpenAmount: -1 },
    { sharpenAmount: NaN, sCurve: NaN },
  ])('returns an exact, independent copy for %o', (options) => {
    const source = textured(9, 5);
    const out = applyEnhancements(source, options);
    expect(out).toEqual(source);
    expect(out.data).not.toBe(source.data);
    expect(out.data.buffer).not.toBe(source.data.buffer);
  });
});

describe('buildSCurveLut', () => {
  it('is the identity at strength 0', () => {
    expect(Array.from(buildSCurveLut(0))).toEqual(Array.from({ length: 256 }, (_, i) => i));
  });

  it.each(STRENGTHS)('is monotonic, symmetric and keeps endpoints at %d', (strength) => {
    const lut = buildSCurveLut(strength);
    expect(lut).toHaveLength(256);
    expect(lut[0]).toBe(0);
    expect(lut[255]).toBe(255);
    expect(lut[128]).toBe(128);
    for (let i = 0; i < 256; i++) {
      if (i > 0) expect(lut[i]!).toBeGreaterThanOrEqual(lut[i - 1]!);
      expect(lut[i]! + lut[255 - i]!).toBe(255);
    }
  });

  it('steepens midtones when positive and flattens them when negative', () => {
    const spread = (s: number) => buildSCurveLut(s)[160]! - buildSCurveLut(s)[96]!;
    expect(spread(1)).toBeGreaterThan(spread(0.5));
    expect(spread(0.5)).toBeGreaterThan(64);
    expect(spread(-0.5)).toBeLessThan(64);
    expect(spread(-1)).toBeLessThan(spread(-0.5));
  });

  it('clamps out-of-range strengths', () => {
    expect(buildSCurveLut(5)).toEqual(buildSCurveLut(1));
    expect(buildSCurveLut(-5)).toEqual(buildSCurveLut(-1));
  });
});

describe('applyUnsharpMask', () => {
  const orientations = [
    { name: 'vertical', horizontal: false },
    { name: 'horizontal', horizontal: true },
  ];

  for (const { name, horizontal } of orientations) {
    it.each(RADII)(`raises contrast on a ${name} edge only near the edge, radius %d`, (radius) => {
      const [w, h] = horizontal ? [7, 40] : [40, 7];
      const source = make(w, h, (x, y) => gray((horizontal ? y : x) < 20 ? 90 : 160));
      const before = source.data.slice();
      const out = applyUnsharpMask(source, 1, radius);
      const at = (p: number) => (horizontal ? red(out, 3, p) : red(out, p, 3));

      expect(at(20) - at(19)).toBeGreaterThan(70);
      expect(at(19)).toBeLessThan(90);
      expect(at(20)).toBeGreaterThan(160);
      const reach = radius * 2;
      for (let p = 0; p < 20 - reach; p++) expect(at(p)).toBe(90);
      for (let p = 20 + reach; p < 40; p++) expect(at(p)).toBe(160);
      expect(source.data).toEqual(before);
    });
  }

  it('sharpens more as amount rises, up to 2', () => {
    const source = make(20, 3, (x) => gray(x < 10 ? 110 : 140));
    const step = (amount: number) => {
      const out = applyUnsharpMask(source, amount);
      return red(out, 10, 1) - red(out, 9, 1);
    };
    expect(step(1)).toBeGreaterThan(step(0.5));
    expect(step(2)).toBeGreaterThan(step(1));
    expect(step(9)).toBe(step(2));
  });

  it.each(RADII)('leaves solid color exact, borders included, radius %d', (radius) => {
    for (const a of [255, 77, 0]) {
      const source = make(11, 6, () => [201, 33, 97, a]);
      expect(applyUnsharpMask(source, 2, radius)).toEqual(source);
    }
  });

  it('saturates instead of wrapping', () => {
    const source = make(12, 3, (x) => gray(x < 6 ? 5 : 250));
    const out = applyUnsharpMask(source, 2);
    expect(red(out, 5, 1)).toBe(0);
    expect(red(out, 6, 1)).toBe(255);
  });

  it('does not let hidden color under transparent pixels halo visible edges', () => {
    const source = make(20, 5, (x) => (x < 10 ? gray(0, 0) : gray(150)));
    expect(applyUnsharpMask(source, 2, 2)).toEqual(source);
  });

  it('defaults to radius 1 and clamps the radius to its limits', () => {
    const source = textured(17, 9);
    const at = (radius?: number) => applyUnsharpMask(source, 1, radius);
    expect(at()).toEqual(at(1));
    expect(at(0)).toEqual(at(1));
    expect(at(50)).toEqual(at(MAX_RADIUS));
  });

  it('reaches into wide shapes only at large sizes', () => {
    // A fold 12 pixels wide, slightly paler than the body around it
    const source = make(80, 3, (x) => gray(x >= 34 && x < 46 ? 190 : 170));
    const lift = (radius: number) => red(applyUnsharpMask(source, 1.5, radius), 40, 1) - 190;
    expect(lift(1)).toBe(0);
    expect(lift(8)).toBeGreaterThan(8);
  });
});

describe('sizes and alpha', () => {
  const sizes: [number, number][] = [[1, 1], [1, 7], [7, 1], [2, 3], [23, 6]];
  for (const [w, h] of sizes) {
    it.each(RADII)(`preserves alpha, size and source at ${w}x${h}, radius %d`, (radius) => {
      const source = textured(w, h);
      const before = source.data.slice();
      const out = applyEnhancements(source, {
        sharpenAmount: 1.5,
        sharpenRadius: radius,
        sCurve: 0.6,
      });
      expect([out.width, out.height, out.data.length]).toEqual([w, h, w * h * 4]);
      expect(alphas(out)).toEqual(alphas(source));
      expect(source.data).toEqual(before);
    });
  }

  it('leaves a 1x1 image unchanged by sharpening', () => {
    const source = make(1, 1, () => [12, 200, 99, 128]);
    expect(applyUnsharpMask(source, 2, 4)).toEqual(source);
  });
});

describe('applyEnhancements', () => {
  it('equals sharpening followed by the S-curve on RGB', () => {
    const source = textured(16, 9);
    const lut = buildSCurveLut(0.7);
    const curve = (b: PixelBuffer) =>
      Array.from(b.data, (v, i) => (i % 4 === 3 ? v : lut[v]!));

    const both = applyEnhancements(source, { sharpenAmount: 1.2, sharpenRadius: 2, sCurve: 0.7 });
    expect(Array.from(both.data)).toEqual(curve(applyUnsharpMask(source, 1.2, 2)));

    const curveOnly = applyEnhancements(source, { sharpenAmount: 0, sCurve: 0.7 });
    expect(Array.from(curveOnly.data)).toEqual(curve(source));

    const sharpenOnly = applyEnhancements(source, { sharpenAmount: 1.2, sharpenRadius: 2 });
    expect(sharpenOnly).toEqual(applyUnsharpMask(source, 1.2, 2));
  });
});
