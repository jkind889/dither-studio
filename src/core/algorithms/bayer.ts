import { compilePalette, findNearestColorIndex } from '../color';
import type { DitherOptions, PixelBuffer } from '../types';
import { runKnollDither } from './knoll';

/**
 * Generates an N x N Bayer threshold matrix (N must be power of 2)
 * normalized into [-0.5, +0.5].
 */
export function generateBayerMatrix(size: 2 | 4 | 8): Float32Array {
  let m: number[][] = [
    [0, 2],
    [3, 1],
  ];

  while (m.length < size) {
    const prev = m.length;
    const next: number[][] = Array.from({ length: prev * 2 }, () =>
      new Array<number>(prev * 2).fill(0),
    );
    for (let y = 0; y < prev; y++) {
      for (let x = 0; x < prev; x++) {
        const v = 4 * m[y]![x]!;
        next[y]![x] = v;
        next[y]![x + prev] = v + 2;
        next[y + prev]![x] = v + 3;
        next[y + prev]![x + prev] = v + 1;
      }
    }
    m = next;
  }

  const total = size * size;
  const flat = new Float32Array(total);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      flat[y * size + x] = (m[y]![x]! + 0.5) / total - 0.5;
    }
  }
  return flat;
}

const MATRIX_CACHE: Partial<Record<2 | 4 | 8, Float32Array>> = {};

function getBayerMatrix(size: 2 | 4 | 8): Float32Array {
  if (!MATRIX_CACHE[size]) {
    MATRIX_CACHE[size] = generateBayerMatrix(size);
  }
  return MATRIX_CACHE[size]!;
}

export function runBayerDither(
  source: PixelBuffer,
  size: 2 | 4 | 8,
  options: DitherOptions,
): { buffer: PixelBuffer; indices: Uint8Array } {
  return runMatrixDither(source, getBayerMatrix(size), size, options);
}

/** Dithers with any size x size grid of nudges in [-0.5, +0.5], repeated across the picture. */
export function runMatrixDither(
  source: PixelBuffer,
  matrix: Float32Array,
  size: number,
  options: DitherOptions,
): { buffer: PixelBuffer; indices: Uint8Array } {
  if (options.mixInks) return runKnollDither(source, matrix, size, options);
  const { width, height, data } = source;
  const out = new Uint8ClampedArray(width * height * 4);
  const indices = new Uint8Array(width * height);
  const compiled = compilePalette(options.palette);
  const spread = 255 * 0.55 * options.strength;
  const slide = Math.floor((options.patternPhase ?? 0) * size);

  for (let y = 0; y < height; y++) {
    const my = (y % size) * size;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = i * 4;
      const offset = matrix[my + ((x + slide) % size)]! * spread;

      const idx = findNearestColorIndex(
        data[p]! + offset,
        data[p + 1]! + offset,
        data[p + 2]! + offset,
        compiled,
        options.useOklab,
      );

      indices[i] = idx;
      const c = options.palette[idx]!;
      out[p] = c.r;
      out[p + 1] = c.g;
      out[p + 2] = c.b;
      out[p + 3] = data[p + 3]!;
    }
  }

  return { buffer: { width, height, data: out }, indices };
}
