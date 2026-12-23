import { describe, expect, it } from 'vitest';
import { getAlgorithmMeta, runDither } from '../src/core/algorithms';
import {
  createRiemersmaWeights,
  generateHilbertOrder,
  hilbertIndexToXY,
  runRiemersmaDither,
} from '../src/core/algorithms/riemersma';
import { compilePalette, findNearestColorIndex, hexToRgb } from '../src/core/color';
import { generateSample } from '../src/core/samples';
import type { DitherOptions, PixelBuffer, RGB } from '../src/core/types';

const BW: RGB[] = [hexToRgb('#000000'), hexToRgb('#ffffff')];
const COLOR = ['#161822', '#00838a', '#ff48b0', '#f7f3e8'].map(hexToRgb);

function makeOptions(overrides: Partial<DitherOptions> = {}): DitherOptions {
  return {
    algorithm: 'riemersma',
    palette: BW,
    serpentine: true,
    strength: 1,
    halftoneCellSize: 5,
    halftoneAngle: 30,
    useOklab: true,
    ...overrides,
  };
}

function makeGray(
  width: number,
  height: number,
  value: (x: number, y: number) => number,
): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data.fill(value(i % width, Math.floor(i / width)), i * 4, i * 4 + 3);
    data[i * 4 + 3] = 255;
  }
  return { width, height, data };
}

function meanRed(buffer: PixelBuffer): number {
  let sum = 0;
  for (let i = 0; i < buffer.data.length; i += 4) sum += buffer.data[i]!;
  return sum / (buffer.width * buffer.height);
}

describe('Hilbert traversal', () => {
  it.each([1, 2, 4, 8, 16, 64])('covers the %i-wide grid in unit steps', (n) => {
    const seen = new Set<number>();
    let prev = hilbertIndexToXY(n, 0);
    for (let d = 0; d < n * n; d++) {
      const cur = hilbertIndexToXY(n, d);
      expect(cur.x >= 0 && cur.x < n && cur.y >= 0 && cur.y < n).toBe(true);
      seen.add(cur.y * n + cur.x);
      if (d > 0) {
        expect(Math.abs(cur.x - prev.x) + Math.abs(cur.y - prev.y)).toBe(1);
      }
      prev = cur;
    }
    expect(seen.size).toBe(n * n);
  });

  it('stays correct when distances exceed 32 bits', () => {
    const n = 131072;
    expect(hilbertIndexToXY(n, 0)).toEqual({ x: 0, y: 0 });
    expect(hilbertIndexToXY(n, n * n - 1)).toEqual({ x: n - 1, y: 0 });
  });

  it.each([
    [13, 7],
    [5, 11],
    [1, 1],
    [1, 9],
    [9, 1],
    [16, 16],
    [17, 3],
    [100, 37],
  ])('visits every pixel of %ix%i once, in curve order', (width, height) => {
    let n = 1;
    while (n < Math.max(width, height)) n *= 2;
    // Reference: walk the whole square and filter, without block skipping.
    const expected: number[] = [];
    for (let d = 0; d < n * n; d++) {
      const { x, y } = hilbertIndexToXY(n, d);
      if (x < width && y < height) expected.push(y * width + x);
    }
    const order = Array.from(generateHilbertOrder(width, height));
    expect(order).toEqual(expected);
    expect(order.length).toBe(width * height);
    expect(new Set(order).size).toBe(width * height);
  });

  it('returns an empty order for an empty image', () => {
    expect(generateHilbertOrder(0, 0).length).toBe(0);
    expect(generateHilbertOrder(4, 0).length).toBe(0);
  });
});

describe('Riemersma dithering', () => {
  it('uses 16 normalized weights decaying to 1/16', () => {
    const w = createRiemersmaWeights();
    expect(w.length).toBe(16);
    expect(w.reduce((a, v) => a + v, 0)).toBeCloseTo(1, 12);
    expect(w[15]! / w[0]!).toBeCloseTo(1 / 16, 12);
    for (let i = 1; i < w.length; i++) expect(w[i]!).toBeLessThan(w[i - 1]!);
  });

  it('is registered in the error-diffusion family', () => {
    expect(getAlgorithmMeta('riemersma').family).toBe('error-diffusion');
    const source = generateSample('sphere-wedge', 13, 7);
    const direct = runRiemersmaDither(source, makeOptions());
    expect(runDither(source, makeOptions()).indices).toEqual(direct.indices);
  });

  it.each([
    ['binary', BW],
    ['four-color', COLOR],
    ['single-color', [hexToRgb('#ff48b0')]],
  ])('outputs valid %s palette entries and preserves source alpha', (_name, palette) => {
    for (const [w, h] of [[13, 7], [5, 11], [1, 1], [64, 48]] as const) {
      for (const useOklab of [true, false]) {
        for (const strength of [0, 1, 2]) {
          const source = generateSample('rotunda-glow', w, h);
          source.data[3] = 0;
          if (w * h > 1) source.data[7] = 127;
          const options = makeOptions({ palette, useOklab, strength });
          const { buffer, indices } = runRiemersmaDither(source, options);
          expect([buffer.width, buffer.height, indices.length]).toEqual([w, h, w * h]);
          const expected = new Uint8ClampedArray(w * h * 4);
          indices.forEach((idx, i) => {
            const c = palette[idx]!;
            expected.set([c.r, c.g, c.b, source.data[i * 4 + 3]!], i * 4);
          });
          expect(buffer.data).toEqual(expected);
        }
      }
    }
  });

  it('rejects invalid dimensions and out-of-range palettes cleanly', () => {
    expect(() => generateHilbertOrder(-1, 4)).toThrow(RangeError);
    expect(() => hilbertIndexToXY(3, 0)).toThrow(RangeError);
    expect(() => hilbertIndexToXY(4, 16)).toThrow(RangeError);
    const tiny = makeGray(2, 2, () => 128);
    expect(() => runRiemersmaDither(tiny, makeOptions({ palette: [] }))).toThrow(RangeError);
  });

  it('is deterministic and leaves the source untouched', () => {
    const source = generateSample('sphere-wedge', 61, 40);
    const before = source.data.slice();
    const a = runRiemersmaDither(source, makeOptions({ palette: COLOR }));
    const b = runRiemersmaDither(source, makeOptions({ palette: COLOR }));
    expect(a.buffer.data).toEqual(b.buffer.data);
    expect(a.indices).toEqual(b.indices);
    expect(source.data).toEqual(before);
  });

  it.each([true, false])('strength 0 is plain nearest color (useOklab=%s)', (useOklab) => {
    const source = generateSample('rotunda-glow', 29, 18);
    const compiled = compilePalette(COLOR);
    const { indices } = runRiemersmaDither(
      source,
      makeOptions({ palette: COLOR, strength: 0, useOklab }),
    );
    const d = source.data;
    const expected = indices.map((_, i) =>
      findNearestColorIndex(d[i * 4]!, d[i * 4 + 1]!, d[i * 4 + 2]!, compiled, useOklab),
    );
    expect(indices).toEqual(expected);
  });

  it.each([true, false])('strength 1 preserves mid-gray ramp tone (useOklab=%s)', (useOklab) => {
    const ramp = makeGray(64, 48, (x) => 104 + x / 4);
    const flat = runRiemersmaDither(ramp, makeOptions({ strength: 0, useOklab }));
    const diffused = runRiemersmaDither(ramp, makeOptions({ useOklab }));
    expect(diffused.indices).not.toEqual(flat.indices);
    expect(new Set(diffused.indices).size).toBe(2);
    expect(Math.abs(meanRed(diffused.buffer) - meanRed(ramp))).toBeLessThan(2);
    expect(Math.abs(meanRed(flat.buffer) - meanRed(ramp))).toBeGreaterThan(10);
  });

  it('does not smear out-of-gamut highlights into later shadows', () => {
    // Pure white is lighter than the paper color, so its error never cancels.
    const palette = ['#0f0f10', '#f4f2eb'].map(hexToRgb);
    const source = makeGray(128, 128, (x) => (x < 64 ? 255 : 15));
    const { indices } = runRiemersmaDither(source, makeOptions({ palette }));
    let stray = 0;
    for (let i = 0; i < indices.length; i++) {
      if (indices[i] !== (i % 128 < 64 ? 1 : 0)) stray++;
    }
    expect(stray).toBeLessThan(12);
  });
});
