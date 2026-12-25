import { describe, expect, it } from 'vitest';
import {
  halftoneSpotThreshold,
  runHalftoneDither,
} from '../src/core/algorithms/halftone';
import {
  evaluateHalftoneSpot,
  HALFTONE_SHAPES,
  runShapedHalftoneDither,
  type HalftoneSpotShape,
} from '../src/core/algorithms/halftoneShapes';
import { hexToRgb } from '../src/core/color';
import type { DitherOptions, PixelBuffer, RGB } from '../src/core/types';

const ANGLES = [0, 15, 30, 45, 75, 90];
const SHAPES = HALFTONE_SHAPES.map((s) => s.id);
const BW: RGB[] = ['#000000', '#ffffff'].map(hexToRgb);
// Deliberately not in luminance order, so index remapping is exercised
const COLOR: RGB[] = ['#ff48b0', '#f7f3e8', '#161822', '#00838a'].map(hexToRgb);

function makeOptions(overrides: Partial<DitherOptions> = {}): DitherOptions {
  return {
    algorithm: 'halftone',
    palette: BW,
    serpentine: false,
    strength: 1,
    halftoneCellSize: 8,
    halftoneAngle: 30,
    useOklab: false,
    ...overrides,
  };
}

/** Horizontal gray ramp between two values, with varying alpha. */
function makeGradient(from: number, to: number, width = 64, height = 48): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const value = from + ((to - from) * (i % width)) / (width - 1);
    data.fill(value, i * 4, i * 4 + 3);
    data[i * 4 + 3] = (i * 37) % 256;
  }
  return { width, height, data };
}

describe('HALFTONE_SHAPES', () => {
  it('lists every shape once with display text', () => {
    expect(SHAPES).toEqual(['circle', 'line', 'diamond', 'cross', 'ellipse', 'ring']);
    for (const shape of HALFTONE_SHAPES) {
      expect(shape.name).not.toBe('');
      expect(shape.summary).not.toBe('');
    }
  });
});

describe('evaluateHalftoneSpot', () => {
  it('matches halftoneSpotThreshold exactly for circles', () => {
    for (const angle of ANGLES) {
      for (const cell of [2, 5, 7.5]) {
        for (let y = -12; y <= 12; y++) {
          for (let x = -12; x <= 12; x++) {
            expect(evaluateHalftoneSpot(x, y, cell, angle, 'circle')).toBe(
              halftoneSpotThreshold(x, y, cell, angle),
            );
          }
        }
      }
    }
  });

  // Unrotated 8px cell: (4,4) is the center, (0,0) a corner, (6,4) is cx=0.5
  // cy=0, and (4,6) is cx=0 cy=0.5.
  it.each<[HalftoneSpotShape, number, number, number, number]>([
    ['circle', 0, 1, 0.5 / Math.SQRT2, 0.5 / Math.SQRT2],
    ['line', 0, 1, 0, 0.5],
    ['diamond', 0, 1, 0.25, 0.25],
    ['cross', 0, 1, 0, 0],
    ['ellipse', 0, 1, 0.4 / Math.hypot(0.8, 1.25), 0.625 / Math.hypot(0.8, 1.25)],
    ['ring', 1, 1, 1 - Math.SQRT1_2, 1 - Math.SQRT1_2],
  ])('follows the %s formula at known cell points', (shape, center, corner, right, below) => {
    expect(evaluateHalftoneSpot(4, 4, 8, 0, shape)).toBeCloseTo(center, 12);
    expect(evaluateHalftoneSpot(0, 0, 8, 0, shape)).toBeCloseTo(corner, 12);
    expect(evaluateHalftoneSpot(6, 4, 8, 0, shape)).toBeCloseTo(right, 12);
    expect(evaluateHalftoneSpot(4, 6, 8, 0, shape)).toBeCloseTo(below, 12);
  });

  it('rotates the line screen with the angle', () => {
    // At 90 degrees the lines run vertically: constant in y, varying in x
    expect(evaluateHalftoneSpot(6, 1, 8, 90, 'line')).toBeCloseTo(0.5, 12);
    expect(evaluateHalftoneSpot(6, 7, 8, 90, 'line')).toBeCloseTo(0.5, 12);
    expect(evaluateHalftoneSpot(4, 1, 8, 90, 'line')).toBeCloseTo(0, 12);
  });

  it.each(SHAPES)('keeps %s finite and within [0, 1] at every angle', (shape) => {
    for (const angle of ANGLES) {
      for (const cell of [2, 5, 7.5]) {
        for (let y = -20; y <= 20; y += 0.5) {
          for (let x = -20; x <= 20; x += 0.5) {
            const value = evaluateHalftoneSpot(x, y, cell, angle, shape);
            if (!(Number.isFinite(value) && value >= 0 && value <= 1)) {
              expect.fail(`${shape} gave ${value} at (${x}, ${y}), ${cell}px, ${angle} deg`);
            }
          }
        }
      }
    }
  });
});

describe('runShapedHalftoneDither', () => {
  it('matches runHalftoneDither exactly for circles', () => {
    const source = makeGradient(0, 255, 32, 16);
    for (const palette of [BW, COLOR]) {
      for (const halftoneAngle of ANGLES) {
        for (const strength of [0, 0.6, 1, 2]) {
          for (const halftoneCellSize of [1, 5, 8]) {
            const options = makeOptions({ palette, halftoneAngle, strength, halftoneCellSize });
            expect(runShapedHalftoneDither(source, options, 'circle')).toEqual(
              runHalftoneDither(source, options),
            );
          }
        }
      }
    }
  });

  it('gives every pair of shapes a measurably different mid-gray screen', () => {
    const source = makeGradient(96, 160);
    const results = SHAPES.map(
      (shape) => runShapedHalftoneDither(source, makeOptions(), shape).indices,
    );
    for (let a = 0; a < results.length; a++) {
      for (let b = a + 1; b < results.length; b++) {
        const differing = results[a]!.filter((v, i) => v !== results[b]![i]).length;
        expect(
          differing / results[a]!.length,
          `${SHAPES[a]} vs ${SHAPES[b]}`,
        ).toBeGreaterThan(0.02);
      }
    }
  });

  it.each(SHAPES)('gets lighter as the source gets lighter with %s', (shape) => {
    const inkLeft = [32, 96, 160, 224].map((gray) => {
      const { indices } = runShapedHalftoneDither(makeGradient(gray, gray), makeOptions(), shape);
      return indices.filter((v) => v === 1).length;
    });
    for (let i = 1; i < inkLeft.length; i++) {
      expect(inkLeft[i]!).toBeGreaterThan(inkLeft[i - 1]!);
    }
  });

  it.each(SHAPES)('conforms to the palette and preserves alpha with %s', (shape) => {
    const source = makeGradient(0, 255);
    for (const palette of [BW, COLOR, [COLOR[0]!]]) {
      const { buffer, indices } = runShapedHalftoneDither(
        source,
        makeOptions({ palette }),
        shape,
      );
      expect([buffer.width, buffer.height]).toEqual([source.width, source.height]);
      const expected = new Uint8ClampedArray(source.data.length);
      indices.forEach((index, i) => {
        const { r, g, b } = palette[index]!;
        expected.set([r, g, b, source.data[i * 4 + 3]!], i * 4);
      });
      expect(buffer.data).toEqual(expected);
      expect(new Set(indices).size).toBe(palette.length);
    }
  });

  it.each(SHAPES)('is deterministic and leaves the source untouched with %s', (shape) => {
    const source = makeGradient(0, 255);
    const before = source.data.slice();
    const options = makeOptions({ palette: COLOR });
    const first = runShapedHalftoneDither(source, options, shape);
    expect(runShapedHalftoneDither(source, options, shape)).toEqual(first);
    expect(source.data).toEqual(before);
  });
});
