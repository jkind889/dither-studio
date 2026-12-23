import { compilePalette, findNearestColorIndex } from '../color';
import type { DitherOptions, PixelBuffer } from '../types';

/** Number of past quantization errors remembered along the curve (power of 2). */
export const RIEMERSMA_QUEUE_SIZE = 16;
/** Weight of the oldest queued error relative to the newest. */
export const RIEMERSMA_DECAY_RATIO = 1 / 16;

/**
 * Per-channel cap on a queued error. Matching in-gamut grays against black and
 * white never exceeds ~156, so the cap is lossless there. It only bites when a
 * color lies outside the palette gamut (or strength > 1), where error would
 * otherwise grow without bound along the curve and smear into later regions.
 */
const ERROR_LIMIT = 160;

/** Exponential weights, index 0 = newest error, normalized to sum to 1. */
export function createRiemersmaWeights(): Float64Array {
  const weights = new Float64Array(RIEMERSMA_QUEUE_SIZE);
  let sum = 0;
  for (let i = 0; i < RIEMERSMA_QUEUE_SIZE; i++) {
    const w = Math.pow(RIEMERSMA_DECAY_RATIO, i / (RIEMERSMA_QUEUE_SIZE - 1));
    weights[i] = w;
    sum += w;
  }
  for (let i = 0; i < RIEMERSMA_QUEUE_SIZE; i++) weights[i] = weights[i]! / sum;
  return weights;
}

/** Writes the curve position into `out` so traversal does not allocate per pixel. */
function writeHilbertXY(n: number, d: number, out: Int32Array): void {
  let x = 0;
  let y = 0;
  let t = d;
  for (let s = 1; s < n; s *= 2) {
    // Arithmetic rather than shifts on `t`: d can exceed 32 bits when n >= 65536.
    const quadrant = t % 4;
    const rx = quadrant >> 1;
    const ry = (quadrant ^ rx) & 1;
    if (ry === 0) {
      if (rx === 1) {
        x = s - 1 - x;
        y = s - 1 - y;
      }
      const swap = x;
      x = y;
      y = swap;
    }
    x += s * rx;
    y += s * ry;
    t = Math.floor(t / 4);
  }
  out[0] = x;
  out[1] = y;
}

/** Maximum power-of-2 grid side whose n² fits in IEEE-754 safe integers (2^26 -> n² = 2^52). */
const MAX_HILBERT_SIDE = 1 << 26;
/** Maximum linear pixel count representable in Int32Array indices (2^31 - 1). */
const MAX_INT32_PIXELS = 0x7fffffff;

let cachedOrderWidth = -1;
let cachedOrderHeight = -1;
let cachedOrder: Int32Array | null = null;

/** Maps distance `d` (0..n²-1) along the Hilbert curve to a cell of an n×n grid (n a power of 2). */
export function hilbertIndexToXY(n: number, d: number): { x: number; y: number } {
  if (
    !Number.isInteger(n) ||
    n < 1 ||
    n > MAX_HILBERT_SIDE ||
    (n & (n - 1)) !== 0
  ) {
    throw new RangeError(`Expected power-of-2 grid side in 1..${MAX_HILBERT_SIDE}`);
  }
  const maxD = n * n;
  if (!Number.isInteger(d) || d < 0 || d >= maxD) {
    throw new RangeError(`Expected Hilbert distance in 0..${maxD - 1}`);
  }
  const xy = new Int32Array(2);
  writeHilbertXY(n, d, xy);
  return { x: xy[0]!, y: xy[1]! };
}

/**
 * Visiting order for a width×height image: linear pixel indices (y * width + x)
 * in Hilbert order over the smallest enclosing power-of-2 square.
 */
export function generateHilbertOrder(width: number, height: number): Int32Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 0 || height < 0) {
    throw new RangeError('Expected non-negative integer image dimensions');
  }
  const total = width * height;
  if (total === 0) return new Int32Array(0);
  if (
    !Number.isSafeInteger(total) ||
    total > MAX_INT32_PIXELS ||
    Math.max(width, height) > MAX_HILBERT_SIDE
  ) {
    throw new RangeError('Image dimensions exceed safe Hilbert traversal bounds');
  }

  const order = new Int32Array(total);
  let n = 1;
  while (n < Math.max(width, height)) n *= 2;

  const xy = new Int32Array(2);
  let count = 0;
  let d = 0;
  while (count < total) {
    writeHilbertXY(n, d, xy);
    const x = xy[0]!;
    const y = xy[1]!;
    if (x < width && y < height) {
      order[count++] = y * width + x;
      d++;
      continue;
    }

    // Each run of size² steps starting at a multiple of size² fills one aligned
    // size×size block, so blocks fully outside the image are skipped whole.
    let size = 1;
    while (size < n) {
      const next = size * 2;
      if (d % (next * next) !== 0) break;
      if (x - (x % next) < width && y - (y % next) < height) break;
      size = next;
    }
    d += size * size;
  }
  return order;
}

function getCachedHilbertOrder(width: number, height: number): Int32Array {
  if (cachedOrder && cachedOrderWidth === width && cachedOrderHeight === height) {
    return cachedOrder;
  }
  const next = generateHilbertOrder(width, height);
  cachedOrderWidth = width;
  cachedOrderHeight = height;
  cachedOrder = next;
  return next;
}

function limitError(e: number): number {
  return e > ERROR_LIMIT ? ERROR_LIMIT : e < -ERROR_LIMIT ? -ERROR_LIMIT : e;
}

export function runRiemersmaDither(
  source: PixelBuffer,
  options: DitherOptions,
): { buffer: PixelBuffer; indices: Uint8Array } {
  const { width, height, data } = source;
  const { palette, strength, useOklab } = options;
  if (!palette.length || palette.length > 256) {
    throw new RangeError('Expected 1 to 256 palette colors');
  }
  const out = new Uint8ClampedArray(width * height * 4);
  const indices = new Uint8Array(width * height);
  const compiled = compilePalette(palette);
  const order = getCachedHilbertOrder(width, height);
  const weights = createRiemersmaWeights();

  // Ring buffers of past errors; `head` is the slot of the newest entry.
  const mask = RIEMERSMA_QUEUE_SIZE - 1;
  const queueR = new Float64Array(RIEMERSMA_QUEUE_SIZE);
  const queueG = new Float64Array(RIEMERSMA_QUEUE_SIZE);
  const queueB = new Float64Array(RIEMERSMA_QUEUE_SIZE);
  let head = 0;

  for (let k = 0; k < order.length; k++) {
    const i = order[k]!;
    const p = i * 4;
    let r = data[p]!;
    let g = data[p + 1]!;
    let b = data[p + 2]!;
    for (let q = 0; q < RIEMERSMA_QUEUE_SIZE; q++) {
      const w = weights[q]!;
      const slot = (head - q) & mask;
      r += queueR[slot]! * w;
      g += queueG[slot]! * w;
      b += queueB[slot]! * w;
    }

    const idx = findNearestColorIndex(r, g, b, compiled, useOklab);
    const c = palette[idx]!;
    indices[i] = idx;
    out[p] = c.r;
    out[p + 1] = c.g;
    out[p + 2] = c.b;
    out[p + 3] = data[p + 3]!;

    head = (head + 1) & mask;
    queueR[head] = limitError((r - c.r) * strength);
    queueG[head] = limitError((g - c.g) * strength);
    queueB[head] = limitError((b - c.b) * strength);
  }

  return { buffer: { width, height, data: out }, indices };
}
