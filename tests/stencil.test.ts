import { describe, expect, it } from 'vitest';
import { runDither } from '../src/core/algorithms';
import { hexToRgb } from '../src/core/color';
import { exportDitherToSvg } from '../src/core/exporters';
import { generateSample } from '../src/core/samples';
import {
  applyStencil,
  DEFAULT_LATTICE,
  enlargeMask,
  invertMask,
  latticeMask,
  layoutWords,
  resolvePaper,
  type LineBox,
  type LineTransform,
  type StencilMask,
} from '../src/core/stencil';
import type { AlgorithmId } from '../src/core/types';

const palette = ['#161822', '#00838a', '#ff48b0', '#f7f3e8'].map(hexToRgb);
const photo = generateSample('rotunda-glow', 80, 60);
const dither = (algorithm: AlgorithmId = 'bayer-4') =>
  runDither(photo, {
    algorithm,
    palette,
    serpentine: true,
    strength: 1,
    halftoneCellSize: 6,
    halftoneAngle: 30,
    useOklab: true,
  });
const leftHalf: StencilMask = {
  width: 80,
  height: 60,
  data: Uint8Array.from({ length: 4800 }, (_, i) => (i % 80 < 40 ? 1 : 0)),
};
const share = (mask: StencilMask) => mask.data.reduce((a, b) => a + b, 0) / mask.data.length;

describe('applyStencil', () => {
  it('keeps the dither inside the mask and leaves paper outside', () => {
    const before = dither();
    const kept = structuredClone(before);
    const { indices, buffer } = applyStencil(before, { mask: leftHalf, paper: 1 });
    for (let i = 0; i < indices.length; i++) {
      expect(indices[i]).toBe(leftHalf.data[i] ? before.indices[i] : 1);
      const { r, g, b } = palette[indices[i]!]!;
      expect([...buffer.data.subarray(i * 4, i * 4 + 4)]).toEqual([r, g, b, 255]);
    }
    expect(before).toEqual(kept);
  });

  it('shows in SVG exports', () => {
    const none = { ...leftHalf, data: new Uint8Array(4800) };
    const svg = exportDitherToSvg(applyStencil(dither(), { mask: none, paper: 2 }));
    expect(svg).toContain('fill="#ff48b0"');
    expect(svg).not.toContain('<path');
  });

  it('drops stipple dots outside the mask', () => {
    const before = dither('voronoi-stipple');
    const { stipples } = applyStencil(before, { mask: leftHalf, paper: 3 });
    expect(stipples!.points).toEqual(before.stipples!.points.filter((p) => p.x < 40));
    expect(stipples!.points.length).toBeGreaterThan(0);
  });

  it('refuses a mask of another size', () => {
    const mask = { width: 8, height: 8, data: new Uint8Array(64) };
    expect(() => applyStencil(dither(), { mask, paper: 0 })).toThrow('8x8');
  });
});

describe('resolvePaper', () => {
  it('uses the chosen ink, or the lightest when there is none', () => {
    expect(resolvePaper(palette, 0)).toBe(0);
    expect(resolvePaper(palette, null)).toBe(3);
    expect(resolvePaper(palette, 9)).toBe(3);
  });
});

describe('latticeMask', () => {
  const lattice = (changes = {}) => latticeMask(120, 90, { ...DEFAULT_LATTICE, ...changes });

  it('leaves more ink with more thickness and less with squarer holes', () => {
    const thick = [0, 0.3, 0.6, 1].map((thickness) => share(lattice({ thickness })));
    expect(thick).toEqual([...thick].sort((a, b) => a - b));
    expect(new Set(thick).size).toBe(4);
    const square = [1.5, 2, 3, 6].map((squareness) => share(lattice({ squareness })));
    expect(square).toEqual([...square].sort((a, b) => b - a));
  });

  it('makes even, circular holes at variety 0 and squareness 2', () => {
    const mask = lattice({ across: 6, variety: 0, thickness: 0, squareness: 2 });
    // A circle covers pi / 4 of its square.
    expect(1 - share(mask)).toBeCloseTo(Math.PI / 4, 1);
    for (let y = 0; y < 20; y++) {
      expect(mask.data.slice(y * 120, y * 120 + 20)).toEqual(
        mask.data.slice((y + 20) * 120 + 60, (y + 20) * 120 + 80),
      );
    }
  });

  it('stays valid at its extremes', () => {
    for (const across of [1, 500]) {
      const mask = lattice({ across, variety: 1, thickness: 1 });
      expect(mask.data.every((v) => v === 0 || v === 1)).toBe(true);
    }
  });
});

describe('layoutWords', () => {
  const wide: LineBox = { left: 4, right: 304, ascent: 140, descent: 2 };
  const short: LineBox = { left: -3, right: 90, ascent: 100, descent: 40 };
  const settings = { size: 1, slant: 0, fill: false };

  /** Where a line's box ends up: the extremes of its four corners */
  function bounds({ left, right, ascent, descent }: LineBox, t: LineTransform) {
    const corners = [left, right].flatMap((x) =>
      [-ascent, descent].map((y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]]),
    );
    const xs = corners.map((c) => c[0]!);
    const ys = corners.map((c) => c[1]!);
    return {
      x0: Math.min(...xs),
      x1: Math.max(...xs),
      y0: Math.min(...ys),
      y1: Math.max(...ys),
    };
  }

  it.each([
    [0, false],
    [25, false],
    [-40, true],
    [12, true],
  ])('keeps slanted lines centered and inside the picture (slant=%i, fill=%s)', (slant, fill) => {
    const lines = [wide, short];
    const placed = layoutWords(lines, 320, 240, { ...settings, slant, fill });
    const all = lines.map((l, i) => bounds(l, placed[i]!));
    for (const { x0, x1, y0, y1 } of all) {
      expect(x0).toBeGreaterThanOrEqual(0);
      expect(x1).toBeLessThanOrEqual(320);
      expect(y0).toBeGreaterThanOrEqual(0);
      expect(y1).toBeLessThanOrEqual(240);
      expect((x0 + x1) / 2).toBeCloseTo(160, 5);
    }
    expect(all[1]!.y0).toBeGreaterThan(all[0]!.y1);
  });

  it('keeps proportions unless told to fill', () => {
    const [a, , , d] = layoutWords([wide], 320, 240, settings)[0]!;
    expect(a).toBeCloseTo(d);
    const lines = [wide, short];
    const filled = layoutWords(lines, 320, 240, { ...settings, fill: true });
    const [first, second] = lines.map((l, i) => bounds(l, filled[i]!));
    expect(first!.x1 - first!.x0).toBeCloseTo(second!.x1 - second!.x0);
    expect(first!.y1 - first!.y0).toBeCloseTo(second!.y1 - second!.y0);
  });

  it('leans to the right for a positive slant', () => {
    // Canvas y points down, so the tops of the letters have a negative y.
    expect(layoutWords([wide], 320, 240, { ...settings, slant: 20 })[0]![2]).toBeLessThan(0);
  });

  it('has nothing to place without lines', () => {
    expect(layoutWords([], 320, 240, settings)).toEqual([]);
  });
});

describe('mask helpers', () => {
  it('enlarges into squares and cuts off the overhang', () => {
    const small = { width: 2, height: 2, data: Uint8Array.from([1, 0, 0, 1]) };
    expect([...enlargeMask(small, 2, 3, 3).data]).toEqual([1, 1, 0, 1, 1, 0, 0, 0, 1]);
  });

  it('inverts there and back', () => {
    expect(share(invertMask(leftHalf))).toBe(0.5);
    expect(invertMask(invertMask(leftHalf))).toEqual(leftHalf);
  });
});
