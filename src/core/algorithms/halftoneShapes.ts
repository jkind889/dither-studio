import { relativeLuminance } from '../color';
import type { DitherOptions, PixelBuffer } from '../types';
import { halftoneSpotThreshold } from './halftone';

export type HalftoneSpotShape =
  | 'circle'
  | 'line'
  | 'diamond'
  | 'cross'
  | 'ellipse'
  | 'ring';

export const HALFTONE_SHAPES: Array<{
  id: HalftoneSpotShape;
  name: string;
  summary: string;
}> = [
  {
    id: 'circle',
    name: 'Circle',
    summary: 'Classic round clustered dot, identical to the standard halftone screen',
  },
  {
    id: 'line',
    name: 'Line',
    summary: 'Parallel rotated lines that swell with tone, like woodcut engraving',
  },
  {
    id: 'diamond',
    name: 'Diamond',
    summary: 'Manhattan-distance diamond screen that joins corners at the midtones',
  },
  {
    id: 'cross',
    name: 'Cross',
    summary: 'Crisp + crosshatch with heavy graphic shadows',
  },
  {
    id: 'ellipse',
    name: 'Ellipse',
    summary: 'Elongated printmaking oval that chains along the screen angle',
  },
  {
    id: 'ring',
    name: 'Ring',
    summary: 'Concentric bullseye ring with an open center',
  },
];

const ELLIPSE_X = 0.8;
const ELLIPSE_Y = 1.25;
const ELLIPSE_NORM = Math.hypot(ELLIPSE_X, ELLIPSE_Y);

/**
 * Evaluates a rotated halftone screen of the given spot shape at (x, y).
 * Returns a threshold in [0, 1]; the lowest values receive ink first.
 * `cellSize` must be positive.
 */
export function evaluateHalftoneSpot(
  x: number,
  y: number,
  cellSize: number,
  angleDeg: number,
  shape: HalftoneSpotShape,
  /** Slides the screen along both of its axes, in cells */
  phase = 0,
): number {
  // Delegate rather than re-derive, so parity holds to the last bit
  if (shape === 'circle') {
    return halftoneSpotThreshold(x, y, cellSize, angleDeg, phase);
  }

  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rx = x * cos - y * sin;
  const ry = x * sin + y * cos;

  // Same cell mapping as halftoneSpotThreshold: coordinates in [-1, 1)
  const cx = ((((rx / cellSize + phase) % 1) + 1) % 1) * 2 - 1;
  const cy = ((((ry / cellSize + phase) % 1) + 1) % 1) * 2 - 1;

  let value: number;
  switch (shape) {
    case 'line':
      value = Math.abs(cy);
      break;
    case 'diamond':
      value = (Math.abs(cx) + Math.abs(cy)) / 2;
      break;
    case 'cross':
      value = Math.min(Math.abs(cx), Math.abs(cy));
      break;
    case 'ellipse':
      value = Math.hypot(cx * ELLIPSE_X, cy * ELLIPSE_Y) / ELLIPSE_NORM;
      break;
    case 'ring':
      value = Math.abs(Math.hypot(cx, cy) / Math.SQRT2 - 0.5) * 2;
      break;
  }
  return Math.max(0, Math.min(1, value));
}

/** Mirrors `runHalftoneDither`, with a selectable spot shape. */
export function runShapedHalftoneDither(
  source: PixelBuffer,
  options: DitherOptions,
  shape: HalftoneSpotShape,
): { buffer: PixelBuffer; indices: Uint8Array } {
  const { width, height, data } = source;
  const out = new Uint8ClampedArray(width * height * 4);
  const indices = new Uint8Array(width * height);

  // Sort palette darkest -> lightest for clean tone-mapped screening
  const sorted = options.palette
    .map((rgb, originalIndex) => ({
      rgb,
      originalIndex,
      lum: relativeLuminance(rgb),
    }))
    .sort((a, b) => a.lum - b.lum);

  const cellSize = Math.max(2, options.halftoneCellSize);
  const angle = options.halftoneAngle;
  const lightest = sorted.length - 1;
  const levels = Math.max(1, lightest);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = i * 4;
      const lum =
        (0.2126 * data[p]! + 0.7152 * data[p + 1]! + 0.0722 * data[p + 2]!) /
        255;

      let pick: number;
      if (lum >= 1) {
        pick = lightest;
      } else {
        const threshold = evaluateHalftoneSpot(
          x,
          y,
          cellSize,
          angle,
          shape,
          options.patternPhase,
        );
        const scaled = lum * levels;
        const base = Math.min(levels - 1, Math.floor(scaled));
        const frac = scaled - base;

        // Invert threshold so darker areas produce larger ink marks.
        // Clamping to `lightest` keeps single-color palettes in range.
        pick =
          frac > 1 - threshold * options.strength
            ? Math.min(lightest, base + 1)
            : base;
      }

      const chosen = sorted[pick]!;
      indices[i] = chosen.originalIndex;
      out[p] = chosen.rgb.r;
      out[p + 1] = chosen.rgb.g;
      out[p + 2] = chosen.rgb.b;
      out[p + 3] = data[p + 3]!;
    }
  }

  return { buffer: { width, height, data: out }, indices };
}
