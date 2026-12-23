import { compilePalette, findNearestColorIndex } from '../color';
import type { DitherOptions, PixelBuffer } from '../types';

/**
 * Generates a tileable N x N blue-noise threshold mask using a compact
 * Mitchell's best-candidate / void-and-cluster approximation (deterministic seed).
 * Values are normalized to [-0.5, +0.5].
 */
export function generateBlueNoiseTile(size = 32): Float32Array {
  const total = size * size;
  const rank = new Int32Array(total).fill(-1);
  const energy = new Float32Array(total);
  const sigma2 = 2 * 1.9 * 1.9;

  // Deterministic PRNG (Mulberry32)
  let seed = 0x9e3779b9;
  const rand = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Precompute wrap-around Gaussian kernel radius 6
  const radius = Math.min(6, Math.floor(size / 2));
  const addPoint = (px: number, py: number, step: number) => {
    rank[py * size + px] = step;
    for (let dy = -radius; dy <= radius; dy++) {
      const y = (py + dy + size) % size;
      const row = y * size;
      for (let dx = -radius; dx <= radius; dx++) {
        const x = (px + dx + size) % size;
        const d2 = dx * dx + dy * dy;
        energy[row + x] = energy[row + x]! + Math.exp(-d2 / sigma2);
      }
    }
  };

  // Seed initial point
  const sx = Math.floor(rand() * size);
  const sy = Math.floor(rand() * size);
  addPoint(sx, sy, 0);

  // Iteratively fill largest void (minimum Gaussian energy)
  for (let step = 1; step < total; step++) {
    let bestIdx = -1;
    let bestVal = Number.POSITIVE_INFINITY;
    for (let i = 0; i < total; i++) {
      if (rank[i] !== -1) continue;
      // Tiny deterministic jitter to break exact symmetries cleanly
      const val = energy[i]! + rand() * 1e-6;
      if (val < bestVal) {
        bestVal = val;
        bestIdx = i;
      }
    }
    addPoint(bestIdx % size, Math.floor(bestIdx / size), step);
  }

  const mask = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    mask[i] = (rank[i]! + 0.5) / total - 0.5;
  }
  return mask;
}

let cachedBlueNoise: { size: number; tile: Float32Array } | null = null;

function getBlueNoiseTile(size = 32): Float32Array {
  if (!cachedBlueNoise || cachedBlueNoise.size !== size) {
    cachedBlueNoise = { size, tile: generateBlueNoiseTile(size) };
  }
  return cachedBlueNoise.tile;
}

export function runBlueNoiseDither(
  source: PixelBuffer,
  options: DitherOptions,
): { buffer: PixelBuffer; indices: Uint8Array } {
  const tileSize = 32;
  const tile = getBlueNoiseTile(tileSize);
  const { width, height, data } = source;
  const out = new Uint8ClampedArray(width * height * 4);
  const indices = new Uint8Array(width * height);
  const compiled = compilePalette(options.palette);
  const spread = 255 * 0.65 * options.strength;

  for (let y = 0; y < height; y++) {
    const ty = (y % tileSize) * tileSize;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = i * 4;
      const offset = tile[ty + (x % tileSize)]! * spread;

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
