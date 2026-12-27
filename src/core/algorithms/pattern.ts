import type { DitherOptions, PatternGrid, PixelBuffer } from '../types';
import { runMatrixDither } from './bayer';

/** The lightest tone a cell can have */
export const MAX_TONE = 63;

/**
 * Spreads tones over a square so that cells with a lower key light up earlier. Cells with equal
 * keys light up together.
 */
export function gridFromKeys(size: 4 | 8, key: (x: number, y: number) => number): PatternGrid {
  const keys = Array.from({ length: size * size }, (_, i) =>
    // Rounded so that equal distances stay equal however they were computed
    Number(key(i % size, Math.floor(i / size)).toFixed(6)),
  );
  const steps = [...new Set(keys)].sort((a, b) => a - b);
  const last = Math.max(1, steps.length - 1);
  return {
    size,
    cells: keys.map((k) => Math.round(MAX_TONE * (1 - steps.indexOf(k) / last))),
  };
}

/** Lines that run down to the right */
export function diagonalGrid(size: 4 | 8): PatternGrid {
  return gridFromKeys(size, (x, y) => (size - 1 - x + y) % size);
}

const DEFAULT_GRID = diagonalGrid(4);

/**
 * The nudge each cell gives its pixel, in [-0.5, +0.5]. Only the order of the tones counts, not
 * how light they are, so no pattern makes the picture lighter or darker overall. Equal tones share
 * the average of their places, which leaves a grid of one tone without any effect.
 */
export function gridToMatrix({ cells }: PatternGrid): Float32Array {
  const total = cells.length;
  const darker = (tone: number) => cells.filter((t) => t < tone).length;
  const equal = (tone: number) => cells.filter((t) => t === tone).length;
  return Float32Array.from(cells, (t) => (darker(t) + equal(t) / 2) / total - 0.5);
}

export function runPatternDither(
  source: PixelBuffer,
  options: DitherOptions,
): { buffer: PixelBuffer; indices: Uint8Array } {
  const grid = options.pattern ?? DEFAULT_GRID;
  return runMatrixDither(source, gridToMatrix(grid), grid.size, options);
}

const PREVIEW_DARK = 14;
const PREVIEW_LIGHT = 236;

/**
 * The bare pattern on `steps` even grays between black and white, side by side. Each step is a
 * square of `tile` pixels.
 */
export function previewGrid(grid: PatternGrid, steps: number, tile: number): PixelBuffer {
  const { size } = grid;
  const matrix = gridToMatrix(grid);
  const width = steps * tile;
  const data = new Uint8ClampedArray(width * tile * 4);
  for (let y = 0; y < tile; y++) {
    for (let x = 0; x < width; x++) {
      const gray = (Math.floor(x / tile) + 1) / (steps + 1);
      const isLight = gray + matrix[(y % size) * size + (x % size)]! > 0.5;
      const p = (y * width + x) * 4;
      data.fill(isLight ? PREVIEW_LIGHT : PREVIEW_DARK, p, p + 3);
      data[p + 3] = 255;
    }
  }
  return { width, height: tile, data };
}
