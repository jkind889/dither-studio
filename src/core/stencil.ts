import { selectStippleInkAndPaper } from './algorithms/stipple';
import type { DitherResult, RGB } from './types';

/** Where the picture is printed: 1 keeps the ink, 0 leaves bare paper. */
export interface StencilMask {
  width: number;
  height: number;
  /** width * height */
  data: Uint8Array;
}

/** A mask with the palette index that shows around it */
export interface Stencil {
  mask: StencilMask;
  paper: number;
}

export type StencilShape = 'words' | 'lattice';

export interface LatticeSettings {
  /** Holes from left to right */
  across: number;
  /** 1.2..6. 2 makes round holes, more makes them square, less makes them pointed. */
  squareness: number;
  /** 0..1. How much ink is left between the holes. */
  thickness: number;
  /** 0..1. How far rows and columns differ in size. */
  variety: number;
}

export const DEFAULT_LATTICE: LatticeSettings = {
  across: 12,
  squareness: 2.4,
  thickness: 0.15,
  variety: 0.6,
};

/** Enlarges a mask into squares of `chunk` pixels, cut off at the picture's edges. */
export function enlargeMask(
  small: StencilMask,
  chunk: number,
  width: number,
  height: number,
): StencilMask {
  if (chunk === 1 && small.width === width && small.height === height) return small;
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = Math.min(small.height - 1, Math.floor(y / chunk)) * small.width;
    for (let x = 0; x < width; x++) {
      data[y * width + x] = small.data[row + Math.min(small.width - 1, Math.floor(x / chunk))]!;
    }
  }
  return { width, height, data };
}

/** Relative sizes of neighboring holes at full variety. They run forward, then backward. */
const RHYTHM_X = [1.1, 0.4, 1.15, 1.35];
const RHYTHM_Y = [1.6, 0.6, 0.6, 0.6, 1.6];

/** For every pixel along one side, its place in its hole from -1 to 1 */
function holePositions(
  length: number,
  hole: number,
  rhythm: number[],
  variety: number,
): Float32Array {
  const sizes = [...rhythm, ...[...rhythm].reverse()].map((r) => hole * (1 + variety * (r - 1)));
  const out = new Float32Array(length);
  let i = 0;
  let start = 0;
  for (let p = 0; p < length; p++) {
    while (p + 0.5 >= start + sizes[i]!) {
      start += sizes[i]!;
      i = (i + 1) % sizes.length;
    }
    out[p] = ((p + 0.5 - start) / sizes[i]!) * 2 - 1;
  }
  return out;
}

/**
 * Ink left over between a grid of holes. A hole is a superellipse: every point where
 * |x|^n + |y|^n is below a limit, with x and y running from -1 to 1 across its cell.
 */
export function latticeMask(
  width: number,
  height: number,
  { across, squareness, thickness, variety }: LatticeSettings,
): StencilMask {
  const hole = Math.max(2, width / Math.max(1, across));
  const reach = 1 - 0.7 * thickness;
  const toPower = (v: number) => (Math.abs(v) / reach) ** squareness;
  const xs = holePositions(width, hole, RHYTHM_X, variety).map(toPower);
  const ys = holePositions(height, hole, RHYTHM_Y, variety).map(toPower);
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data[y * width + x] = xs[x]! + ys[y]! > 1 ? 1 : 0;
  }
  return { width, height, data };
}

export function invertMask({ width, height, data }: StencilMask): StencilMask {
  return { width, height, data: data.map((v) => 1 - v) };
}

/** The ink to use as paper: the chosen one, or the lightest if none is chosen */
export function resolvePaper(palette: RGB[], chosen: number | null): number {
  return chosen !== null && chosen < palette.length
    ? chosen
    : selectStippleInkAndPaper(palette).paper;
}

/**
 * Leaves only paper outside the mask. Paper is one of the inks, so every export works as before.
 * Stipple dots centered outside the mask are dropped.
 */
export function applyStencil(result: DitherResult, { mask, paper }: Stencil): DitherResult {
  const { width, height } = result.buffer;
  if (mask.width !== width || mask.height !== height) {
    throw new RangeError(
      `Stencil is ${mask.width}x${mask.height}, but the picture is ${width}x${height}`,
    );
  }
  const data = new Uint8ClampedArray(result.buffer.data);
  const indices = new Uint8Array(result.indices);
  const { r, g, b } = result.palette[paper]!;
  for (let i = 0; i < indices.length; i++) {
    if (mask.data[i] !== 0) continue;
    const p = i * 4;
    indices[i] = paper;
    data[p] = r;
    data[p + 1] = g;
    data[p + 2] = b;
    data[p + 3] = 255;
  }
  const out: DitherResult = { ...result, buffer: { width, height, data }, indices };
  if (result.stipples) {
    out.stipples = {
      ...result.stipples,
      points: result.stipples.points.filter(({ x, y }) => {
        const px = Math.max(0, Math.min(width - 1, Math.floor(x)));
        const py = Math.max(0, Math.min(height - 1, Math.floor(y)));
        return mask.data[py * width + px] !== 0;
      }),
    };
  }
  return out;
}
