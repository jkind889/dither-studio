import { describe, expect, it } from 'vitest';
import { runDither, supportsInkMixing } from '../src/core/algorithms';
import { generateBayerMatrix } from '../src/core/algorithms/bayer';
import { planLength } from '../src/core/algorithms/knoll';
import { gridToMatrix } from '../src/core/algorithms/pattern';
import { compilePalette, findNearestColorIndex, hexToRgb } from '../src/core/color';
import { WebGLDitherPipeline } from '../src/core/gpu';
import { BUILTIN_PATTERNS } from '../src/core/patterns';
import { generateSample } from '../src/core/samples';
import type { AlgorithmId, DitherOptions, PixelBuffer, RGB } from '../src/core/types';

const photo = generateSample('rotunda-glow', 80, 60);
const inks = (...hexes: string[]) => hexes.map(hexToRgb);
const options: DitherOptions = {
  algorithm: 'bayer-4',
  palette: inks('#161822', '#00838a', '#ff48b0', '#f7f3e8'),
  serpentine: true,
  strength: 1,
  halftoneCellSize: 6,
  halftoneAngle: 30,
  useOklab: true,
  mixInks: true,
};
const dither = (source: PixelBuffer, changes: Partial<DitherOptions> = {}) =>
  runDither(source, { ...options, ...changes });

function flat({ r, g, b }: RGB, size = 16, alpha = 255): PixelBuffer {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let p = 0; p < data.length; p += 4) data.set([r, g, b, alpha], p);
  return { width: size, height: size, data };
}

/** How many of every 16 pixels each ink gets */
function shares(indices: Uint8Array, inkCount: number): number[] {
  const counts = new Array<number>(inkCount).fill(0);
  for (const i of indices) counts[i]!++;
  return counts.map((n) => (n * 16) / indices.length);
}

describe('ink mixing', () => {
  it('blends pink and blue without borrowing navy, unlike plain Bayer', () => {
    const palette = inks('#ffffff', '#f075dc', '#2459f5', '#2c2f9c');
    const purple = flat({ r: 138, g: 103, b: 232 });
    const share = (mixInks: boolean) =>
      shares(dither(purple, { palette, mixInks, useOklab: false }).indices, 4);
    expect(share(true)).toEqual([0, 8, 8, 0]);
    expect(share(false)[3]).toBeGreaterThan(0);
  });

  it('mixes inks of similar lightness in the right proportion', () => {
    const palette = inks('#c83c3c', '#3cc83c');
    const mostlyRed = flat({ r: 165, g: 95, b: 60 });
    const share = (mixInks: boolean) =>
      shares(dither(mostlyRed, { palette, mixInks, useOklab: false }).indices, 2);
    expect(share(true)).toEqual([12, 4]);
    expect(share(false)).toEqual([16, 0]);
  });

  it.each([true, false])('leaves areas that match an ink solid (useOklab=%s)', (useOklab) => {
    options.palette.forEach((ink, i) => {
      const { indices } = dither(flat(ink), { useOklab, algorithm: 'bayer-8' });
      expect(new Set(indices)).toEqual(new Set([i]));
    });
  });

  it('gives a color that no mix can reach its closest mix', () => {
    const red = flat({ r: 255, g: 0, b: 0 });
    const { indices } = dither(red, { palette: inks('#000000', '#ffffff'), useOklab: false });
    // A third of white is the point between black and white nearest to red.
    expect(shares(indices, 2)[1]).toBeCloseTo(16 / 3, 0);
  });

  it.each([true, false])('is plain nearest color at strength 0 (useOklab=%s)', (useOklab) => {
    const { indices } = dither(photo, { strength: 0, useOklab });
    const compiled = compilePalette(options.palette);
    const nearest = indices.map((_, i) => {
      const [r, g, b] = photo.data.subarray(i * 4, i * 4 + 3);
      return findNearestColorIndex(r!, g!, b!, compiled, useOklab);
    });
    expect(indices).toEqual(nearest);
  });

  it('hands lighter inks to lighter squares', () => {
    const gray = flat({ r: 128, g: 128, b: 128 }, 4);
    const { indices } = dither(gray, { palette: inks('#ffffff', '#000000'), useOklab: false });
    const matrix = generateBayerMatrix(4);
    indices.forEach((ink, i) => expect(ink).toBe(matrix[i]! > 0 ? 0 : 1));
  });

  it('keeps transparency and writes the ink that each index names', () => {
    const { buffer, indices } = dither(flat({ r: 90, g: 120, b: 200 }, 8, 77));
    indices.forEach((ink, i) => {
      const { r, g, b } = options.palette[ink]!;
      expect([...buffer.data.subarray(i * 4, i * 4 + 4)]).toEqual([r, g, b, 77]);
    });
  });

  it('slides with the pattern phase and is back after one repeat', () => {
    const still = dither(photo).indices;
    expect(dither(photo, { patternPhase: 0.5 }).indices).not.toEqual(still);
    expect(dither(photo, { patternPhase: 1 }).indices).toEqual(still);
  });
});

describe('ink mixing on painted patterns', () => {
  const grid = (cells: number[]) => ({ size: 4 as const, cells });

  it.each([4, 8] as const)('prints like Bayer on its own %i grid', (size) => {
    const pattern = BUILTIN_PATTERNS.find((p) => p.id === `bayer-${size}`)!;
    expect(dither(photo, { algorithm: 'pattern', pattern }).indices).toEqual(
      dither(photo, { algorithm: `bayer-${size}` }).indices,
    );
  });

  it('prints flat areas of the nearest ink from a grid of one tone', () => {
    const pattern = grid(new Array<number>(16).fill(31));
    expect(dither(photo, { algorithm: 'pattern', pattern }).indices).toEqual(
      dither(photo, { strength: 0 }).indices,
    );
  });

  it('plans one dot per square, or per tone when tones cover equal areas', () => {
    const length = (cells: number[]) => planLength(gridToMatrix(grid(cells)));
    const each = (tone: (i: number) => number) => Array.from({ length: 16 }, (_, i) => tone(i));
    expect(length(each((i) => i))).toBe(16);
    expect(length(each((i) => i % 4))).toBe(4);
    expect(length(each((i) => (i < 12 ? 0 : 9)))).toBe(4);
    expect(length(each((i) => (i === 0 ? 0 : 9)))).toBe(16);
    expect(length(each(() => 5))).toBe(1);
  });
});

describe('the switch', () => {
  it('is off unless asked for', () => {
    const { mixInks: _, ...plain } = options;
    expect(runDither(photo, plain).indices).toEqual(dither(photo, { mixInks: false }).indices);
    expect(dither(photo).indices).not.toEqual(dither(photo, { mixInks: false }).indices);
  });

  it('changes only the engines that support it', () => {
    const others: AlgorithmId[] = ['blue-noise', 'halftone', 'atkinson', 'riemersma'];
    for (const algorithm of others) {
      expect(supportsInkMixing(algorithm)).toBe(false);
      expect(dither(photo, { algorithm }).indices).toEqual(
        dither(photo, { algorithm, mixInks: false }).indices,
      );
    }
    for (const algorithm of ['bayer-2', 'bayer-4', 'bayer-8', 'pattern'] as const) {
      expect(supportsInkMixing(algorithm)).toBe(true);
    }
  });

  it('sends video to the CPU, since the shader cannot mix inks', () => {
    // The refusal comes before any WebGL call, so no context is needed.
    const pipeline = Object.create(WebGLDitherPipeline.prototype) as WebGLDitherPipeline;
    expect(pipeline.renderDither(photo, 80, 60, options)).toBe(false);
  });
});
