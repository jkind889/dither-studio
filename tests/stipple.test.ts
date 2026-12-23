import { describe, expect, it } from 'vitest';
import { runDither } from '../src/core/algorithms';
import { relativeLuminance } from '../src/core/color';
import {
  computeVoronoiStipples,
  exportStipplesToSvg,
  runStippleDither,
  selectStippleInkAndPaper,
} from '../src/core/algorithms/stipple';
import type { DitherOptions } from '../src/core/types';

const options: DitherOptions = {
  algorithm: 'voronoi-stipple',
  palette: [{ r: 120, g: 90, b: 110 }, { r: 250, g: 240, b: 230 }, { r: 12, g: 6, b: 40 }],
  strength: 1,
  serpentine: false,
  halftoneAngle: 0,
  halftoneCellSize: 4,
  useOklab: true,
};

function gray(width: number, height: number, value: (x: number) => number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data.fill(value(i % width), i * 4, i * 4 + 3);
    data[i * 4 + 3] = 255;
  }
  return { width, height, data };
}

describe('weighted Voronoi stippling', () => {
  const split = gray(80, 48, x => x < 40 ? 0 : 240);

  it('repeats coordinates, indexed pixels and RGBA bytes exactly', () => {
    expect(computeVoronoiStipples(split)).toEqual(computeVoronoiStipples(split));
    const a = runDither(split, options);
    const b = runStippleDither(split, options);
    expect(a.indices).toEqual(b.indices);
    expect(a.buffer).toEqual(b.buffer);
  });

  it('places more dots in shadows and increases density with strength', () => {
    const { points } = computeVoronoiStipples(split);
    expect(points.filter(p => p.x < 40).length).toBeGreaterThan(points.length * 0.7);
    expect(computeVoronoiStipples(split, { strength: 2 }).points.length).toBeGreaterThan(points.length);
    expect(computeVoronoiStipples(split, { strength: 0 }).points).toHaveLength(0);
  });

  it('moves a single site to the darkness-weighted centroid', () => {
    const { points } = computeVoronoiStipples(gray(3, 1, x => x * 128));
    const weight = 1 - relativeLuminance({ r: 128, g: 128, b: 128 });
    expect(points).toHaveLength(1);
    expect(points[0]!.x).toBeCloseTo((0.5 + 1.5 * weight) / (1 + weight), 6);
    expect(points[0]!.y).toBe(0.5);
  });

  it('handles white, black and single-pixel inputs', () => {
    expect(computeVoronoiStipples(gray(32, 32, () => 255)).points).toHaveLength(0);
    expect(computeVoronoiStipples(gray(32, 32, () => 0)).points.length).toBeGreaterThan(1);
    for (const tone of [0, 255]) {
      expect(runStippleDither(gray(1, 1, () => tone), options).indices[0]).toBe(tone ? 1 : 2);
    }
  });

  it('uses the original ink and paper indices for every opaque pixel', () => {
    const { buffer, indices } = runStippleDither(split, options);
    expect(new Set(indices)).toEqual(new Set([1, 2]));
    for (let i = 0; i < indices.length; i++) {
      const { r, g, b } = options.palette[indices[i]!]!;
      expect([...buffer.data.subarray(i * 4, i * 4 + 4)]).toEqual([r, g, b, 255]);
    }
  });

  it('exports one scaled finite circle per point over the paper rect', () => {
    const result = computeVoronoiStipples(split);
    const svg = exportStipplesToSvg(result, '#123', '#fedcba', 2);
    expect(svg).toContain('viewBox="0 0 160 96"');
    expect(svg).toContain('<rect width="160" height="96" fill="#fedcba"/>');
    expect(svg).toContain('<g fill="#123">');
    const circles = [...svg.matchAll(/<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)"\/>/g)];
    expect(circles).toHaveLength(result.points.length);
    circles.forEach((match, i) => {
      const p = result.points[i]!;
      expect(Number(match[1])).toBeCloseTo(p.x * 2, 3);
      expect(Number(match[2])).toBeCloseTo(p.y * 2, 3);
      expect(Number(match[3])).toBeCloseTo(p.radius * 2, 3);
    });
  });

  it('renders a 320x240 gradient in under 250 ms', () => {
    const gradient = gray(320, 240, x => 255 * x / 319);
    const result = runDither(gradient, options);
    console.info(`320x240 stippling: ${result.durationMs.toFixed(2)} ms`);
    expect(result.durationMs).toBeLessThan(250);
    expect(result.stipples).toBeDefined();
    expect(result.stipples!.points.length).toBeGreaterThan(0);
  });

  it('validates SVG inputs, rounds viewBox, and filters degenerate circles', () => {
    expect(() =>
      exportStipplesToSvg({ width: -1, height: 10, points: [] }, '#000', '#fff'),
    ).toThrow(RangeError);
    expect(() =>
      exportStipplesToSvg({ width: 10, height: 10, points: [] }, '#000', '#fff', 0),
    ).toThrow(RangeError);
    expect(() =>
      exportStipplesToSvg({ width: 10, height: 10, points: [] }, 'red', '#fff'),
    ).toThrow();

    const svg = exportStipplesToSvg(
      {
        width: 3,
        height: 10,
        points: [
          { x: 1.5, y: 5, radius: 1 },
          { x: Number.NaN, y: 2, radius: 1 },
          { x: 1, y: 2, radius: -0.5 },
          { x: 1, y: 2, radius: 0 },
          { x: 100, y: 2, radius: 1 },
        ],
      },
      '#111111',
      '#ffffff',
      0.1,
    );
    expect(svg).toContain('viewBox="0 0 0.3 1"');
    const circles = [...svg.matchAll(/<circle /g)];
    expect(circles).toHaveLength(1);
  });

  it('handles equal-luminance palettes and transparent pixels cleanly', () => {
    const iso = selectStippleInkAndPaper([
      { r: 100, g: 100, b: 100 },
      { r: 100, g: 100, b: 100 },
    ]);
    expect(iso.ink).toBe(0);
    expect(iso.paper).toBe(1);

    const transparent = {
      width: 16,
      height: 16,
      data: new Uint8ClampedArray(16 * 16 * 4), // rgba(0, 0, 0, 0)
    };
    expect(computeVoronoiStipples(transparent).points).toHaveLength(0);
    const dithered = runStippleDither(transparent, options);
    expect(dithered.buffer.data[3]).toBe(0);
  });
});
