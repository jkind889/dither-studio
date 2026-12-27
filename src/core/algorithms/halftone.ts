import { relativeLuminance } from '../color';
import type { DitherOptions, PixelBuffer } from '../types';

/**
 * Evaluates a rotated clustered-dot halftone screen value in [0, 1] at (x, y).
 * Lower values sit near the center of a halftone cell; higher values sit at edges.
 */
export function halftoneSpotThreshold(
  x: number,
  y: number,
  cellSize: number,
  angleDeg: number,
  /** Slides the screen along both of its axes, in cells */
  phase = 0,
): number {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const rx = x * cos - y * sin;
  const ry = x * sin + y * cos;

  // Map into cell coordinates [-1, 1]
  const u = (((rx / cellSize + phase) % 1) + 1) % 1;
  const v = (((ry / cellSize + phase) % 1) + 1) % 1;
  const cx = u * 2 - 1;
  const cy = v * 2 - 1;

  // Smooth circular dot distance normalized into [0, 1]
  const dist = Math.sqrt(cx * cx + cy * cy) / Math.SQRT2;
  return Math.max(0, Math.min(1, dist));
}

export function runHalftoneDither(
  source: PixelBuffer,
  options: DitherOptions,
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
        const threshold = halftoneSpotThreshold(x, y, cellSize, angle, options.patternPhase);
        const scaled = lum * levels;
        const base = Math.min(levels - 1, Math.floor(scaled));
        const frac = scaled - base;

        // Invert threshold so darker areas produce larger ink dots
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
