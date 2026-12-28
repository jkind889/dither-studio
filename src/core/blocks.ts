import type { PixelBuffer } from './types';

export interface BlockSettings {
  /** Usual side of a block in pixels, 2 or more */
  size: number;
  /** 0..1. Share of regions with blocks half or twice the usual size. */
  variety: number;
  /** 0..1. How far from its own place a block may take its color, up to two blocks away. */
  scatter: number;
  /** Changes which regions and blocks differ, and how */
  seed: number;
}

export const DEFAULT_BLOCKS: BlockSettings = { size: 10, variety: 0.6, scatter: 0.3, seed: 1 };

/** Blocks along each side of a region at the usual size, so half and double sizes also fit it */
const REGION_BLOCKS = 4;

/** A repeatable random number in [0, 1) for a place and a purpose */
function hash(x: number, y: number, seed: number, purpose: number): number {
  let h = Math.imul(x, 0x165667b1) ^ Math.imul(y, 0x27d4eb2f);
  h ^= Math.imul(seed, 0x9e3779b1) ^ Math.imul(purpose, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/**
 * Breaks a picture into flat blocks of color. Block size varies from region to region, and
 * scatter lets blocks swap places with their surroundings. Transparency keeps its own outline.
 */
export function applyColorBlocks(
  source: PixelBuffer,
  { size, variety, scatter, seed }: BlockSettings,
): PixelBuffer {
  const { width, height, data } = source;
  const out = new Uint8ClampedArray(data);
  const usual = Math.max(2, Math.round(size));
  // Even, so that half a block is still a whole number of pixels
  const base = usual % 2 === 0 || variety === 0 ? usual : usual + 1;
  const region = base * REGION_BLOCKS;

  const paintBlock = (x0: number, y0: number, side: number) => {
    const reach = scatter * 2 * side;
    const shift = (purpose: number) =>
      Math.round((hash(x0, y0, seed, purpose) * 2 - 1) * reach);
    // Blocks at the edge read the same number of pixels as any other.
    const fromX = Math.max(0, Math.min(width - side, x0 + shift(1)));
    const fromY = Math.max(0, Math.min(height - side, y0 + shift(2)));
    let r = 0;
    let g = 0;
    let b = 0;
    let weight = 0;
    for (let y = fromY; y < Math.min(height, fromY + side); y++) {
      for (let x = fromX; x < Math.min(width, fromX + side); x++) {
        const p = (y * width + x) * 4;
        const a = data[p + 3]!;
        r += data[p]! * a;
        g += data[p + 1]! * a;
        b += data[p + 2]! * a;
        weight += a;
      }
    }
    // Nothing visible to take a color from
    if (weight === 0) return;
    r /= weight;
    g /= weight;
    b /= weight;
    for (let y = y0; y < Math.min(height, y0 + side); y++) {
      for (let x = x0; x < Math.min(width, x0 + side); x++) {
        const p = (y * width + x) * 4;
        out[p] = r;
        out[p + 1] = g;
        out[p + 2] = b;
      }
    }
  };

  for (let ry = 0; ry < height; ry += region) {
    for (let rx = 0; rx < width; rx += region) {
      const roll = hash(rx, ry, seed, 0);
      const side = roll >= variety ? base : roll < variety / 2 ? base / 2 : base * 2;
      for (let y = ry; y < Math.min(height, ry + region); y += side) {
        for (let x = rx; x < Math.min(width, rx + region); x += side) paintBlock(x, y, side);
      }
    }
  }
  return { width, height, data: out };
}
