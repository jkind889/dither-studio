import type { PixelBuffer } from './types';

/**
 * Pre-dither enhancement: unsharp-mask edge sharpening and S-curve tone mapping.
 * Out-of-range options are clamped; NaN counts as neutral.
 */
export interface EnhanceOptions {
  /** Unsharp mask strength (0..2, 0 = off) */
  sharpenAmount: number;
  /**
   * Gaussian sigma of the unsharp mask in pixels (1..12, default 1). Small sizes bring out texture,
   * large ones folds and shapes.
   */
  sharpenRadius?: number;
  /** Midtone contrast (-1..1, default 0; positive steepens, negative flattens) */
  sCurve?: number;
}

const MAX_AMOUNT = 2;
export const MIN_RADIUS = 1;
export const MAX_RADIUS = 12;

function clampRange(v: number, min: number, max: number, fallback: number): number {
  return Number.isNaN(v) ? fallback : Math.min(max, Math.max(min, v));
}

function cloneBuffer(source: PixelBuffer): PixelBuffer {
  return {
    width: source.width,
    height: source.height,
    data: new Uint8ClampedArray(source.data),
  };
}

/**
 * Builds a 256-entry tone curve. Positive strengths blend towards smootherstep
 * (midtone slope up to 1.875); negative strengths blend towards the reflection
 * of smoothstep about the identity (midtone slope down to 0.5). Both blends are
 * monotonic. Byte values have no exact centre, so the curve is point-symmetric
 * about 127.5: lut[255 - i] === 255 - lut[i].
 */
export function buildSCurveLut(strength: number): Uint8Array {
  const s = clampRange(strength, -1, 1, 0);
  const lut = new Uint8Array(256);
  for (let i = 0; i < 128; i++) {
    const t = i / 255;
    const curve =
      s > 0 ? t * t * t * (t * (t * 6 - 15) + 10) : t * t * (3 - 2 * t);
    const v = Math.round((t + s * (curve - t)) * 255);
    lut[i] = v;
    lut[255 - i] = 255 - v;
  }
  return lut;
}

/** Normalized Gaussian weights, truncated at two sigma. */
function gaussianKernel(sigma: number): Float32Array {
  const half = Math.ceil(sigma * 2);
  const kernel = new Float32Array(half * 2 + 1);
  let sum = 0;
  for (let i = -half; i <= half; i++) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + half] = w;
    sum += w;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i]! /= sum;
  return kernel;
}

/** Separable blur of one plane with edge samples replicated past the border. */
function blurPlane(
  plane: Float32Array,
  width: number,
  height: number,
  kernel: Float32Array,
): Float32Array {
  const taps = kernel.length;
  const half = (taps - 1) >> 1;
  const horizontal = new Float32Array(plane.length);
  const out = new Float32Array(plane.length);
  // One padded scanline keeps border clamping out of the inner loop.
  const line = new Float32Array(width + half * 2);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    line.fill(plane[row]!, 0, half);
    line.set(plane.subarray(row, row + width), half);
    line.fill(plane[row + width - 1]!, half + width);
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let k = 0; k < taps; k++) sum += line[x + k]! * kernel[k]!;
      horizontal[row + x] = sum;
    }
  }

  // Accumulate whole rows so the vertical pass stays cache-friendly.
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let k = 0; k < taps; k++) {
      const weight = kernel[k]!;
      const sampleRow = Math.min(height - 1, Math.max(0, y + k - half)) * width;
      for (let x = 0; x < width; x++) {
        out[row + x]! += horizontal[sampleRow + x]! * weight;
      }
    }
  }
  return out;
}

/**
 * Sharpens edges by adding `amount * (luma - blurredLuma)` equally to R, G and B.
 * Working on one luma plane avoids color fringes and needs a single blur.
 * If any pixel is translucent the blur is alpha-weighted, so color hidden under
 * transparent pixels cannot leave a halo on visible edges.
 */
export function applyUnsharpMask(
  source: PixelBuffer,
  amount: number,
  radius = 1,
): PixelBuffer {
  const out = cloneBuffer(source);
  const gain = clampRange(amount, 0, MAX_AMOUNT, 0);
  if (gain === 0) return out;

  const { width, height } = source;
  const src = source.data;
  const dst = out.data;
  const count = width * height;
  const luma = new Float32Array(count);
  let opaque = true;
  for (let i = 0, p = 0; i < count; i++, p += 4) {
    luma[i] = 0.2126 * src[p]! + 0.7152 * src[p + 1]! + 0.0722 * src[p + 2]!;
    if (src[p + 3] !== 255) opaque = false;
  }

  const kernel = gaussianKernel(clampRange(radius, MIN_RADIUS, MAX_RADIUS, 1));
  let blurred: Float32Array;
  if (opaque) {
    blurred = blurPlane(luma, width, height, kernel);
  } else {
    const alpha = new Float32Array(count);
    const weighted = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const a = src[i * 4 + 3]!;
      alpha[i] = a;
      weighted[i] = luma[i]! * a;
    }
    blurred = blurPlane(weighted, width, height, kernel);
    const coverage = blurPlane(alpha, width, height, kernel);
    for (let i = 0; i < count; i++) {
      // Fully transparent pixels stay as they are.
      blurred[i] = alpha[i]! > 0 ? blurred[i]! / coverage[i]! : luma[i]!;
    }
  }

  for (let i = 0, p = 0; i < count; i++, p += 4) {
    const delta = gain * (luma[i]! - blurred[i]!);
    // Uint8ClampedArray rounds and clamps on write.
    dst[p] = src[p]! + delta;
    dst[p + 1] = src[p + 1]! + delta;
    dst[p + 2] = src[p + 2]! + delta;
  }
  return out;
}

/**
 * Sharpens, then applies the S-curve to RGB. Always returns a new buffer;
 * neutral stages are skipped, so fully neutral options cost one copy.
 */
export function applyEnhancements(
  source: PixelBuffer,
  options: EnhanceOptions,
): PixelBuffer {
  const out = applyUnsharpMask(source, options.sharpenAmount, options.sharpenRadius);
  const strength = clampRange(options.sCurve ?? 0, -1, 1, 0);
  if (strength === 0) return out;

  const lut = buildSCurveLut(strength);
  const data = out.data;
  for (let p = 0; p < data.length; p += 4) {
    data[p] = lut[data[p]!]!;
    data[p + 1] = lut[data[p + 1]!]!;
    data[p + 2] = lut[data[p + 2]!]!;
  }
  return out;
}
