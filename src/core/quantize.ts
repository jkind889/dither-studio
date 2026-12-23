import { oklabToRgb, relativeLuminance, rgbToHex, rgbToOklab } from './color';
import type { PixelBuffer, RGB } from './types';

const MIN_COLORS = 2;
const MAX_COLORS = 8;
const DEFAULT_MAX_SAMPLES = 4096;
const MAX_LLOYD_ITERATIONS = 20;
const CONVERGENCE_EPS_SQ = 1e-9;

function createMulberry32(initialSeed: number): () => number {
  let seed = initialSeed | 0;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampColorCount(colorCount: number): number {
  if (Number.isNaN(colorCount)) return MIN_COLORS;
  if (!Number.isFinite(colorCount)) return colorCount > 0 ? MAX_COLORS : MIN_COLORS;
  return Math.max(MIN_COLORS, Math.min(MAX_COLORS, Math.round(colorCount)));
}

/**
 * Extracts a perceptual palette from a pixel buffer using deterministic
 * stratified subsampling, k-means++ initialization, and Lloyd iterations in
 * OKLab color space. Returned hex strings are sorted dark -> light by
 * relative luminance.
 */
export function extractOklabPalette(
  buffer: PixelBuffer,
  colorCount: number,
  maxSamples = DEFAULT_MAX_SAMPLES,
): string[] {
  const k = clampColorCount(colorCount);
  const { width, height, data } = buffer;
  const totalPixels = Math.min(
    Math.max(0, Math.floor(width) * Math.floor(height)),
    Math.floor(data.length / 4),
  );

  if (totalPixels === 0) {
    return Array.from({ length: k }, () => '#000000');
  }

  const effectiveMaxSamples = Math.max(
    k,
    Math.floor(Number.isFinite(maxSamples) ? maxSamples : DEFAULT_MAX_SAMPLES),
  );

  // Collect opaque pixel indices (alpha >= 128) so transparent backgrounds
  // don't pollute extracted palettes with phantom black. Fall back to all
  // pixels if the buffer is completely transparent.
  let opaqueCount = 0;
  for (let i = 0; i < totalPixels; i++) {
    if (data[i * 4 + 3]! >= 128) opaqueCount++;
  }
  const useOpaqueOnly = opaqueCount > 0 && opaqueCount < totalPixels;
  const poolSize = useOpaqueOnly ? opaqueCount : totalPixels;
  const sampleCount = Math.min(poolSize, effectiveMaxSamples);

  // Deterministic PRNG seeded by dimensions & requested palette size
  const rand = createMulberry32(
    (0x9e3779b9 ^ Math.imul(width, 0x85ebca6b) ^ Math.imul(height, 0xc2b2ae35) ^ k) >>> 0,
  );

  const sampleL = new Float32Array(sampleCount);
  const sampleA = new Float32Array(sampleCount);
  const sampleB = new Float32Array(sampleCount);

  if (useOpaqueOnly) {
    const opaqueIndices = new Uint32Array(opaqueCount);
    let cursor = 0;
    for (let i = 0; i < totalPixels; i++) {
      if (data[i * 4 + 3]! >= 128) {
        opaqueIndices[cursor++] = i;
      }
    }
    if (opaqueCount <= sampleCount) {
      for (let i = 0; i < opaqueCount; i++) {
        const p = opaqueIndices[i]! * 4;
        const lab = rgbToOklab({ r: data[p]!, g: data[p + 1]!, b: data[p + 2]! });
        sampleL[i] = lab.L;
        sampleA[i] = lab.a;
        sampleB[i] = lab.b;
      }
    } else {
      for (let i = 0; i < sampleCount; i++) {
        const start = Math.floor((i * opaqueCount) / sampleCount);
        const end = Math.floor(((i + 1) * opaqueCount) / sampleCount);
        const span = Math.max(1, end - start);
        const pick = Math.min(opaqueCount - 1, start + Math.floor(rand() * span));
        const p = opaqueIndices[pick]! * 4;
        const lab = rgbToOklab({ r: data[p]!, g: data[p + 1]!, b: data[p + 2]! });
        sampleL[i] = lab.L;
        sampleA[i] = lab.a;
        sampleB[i] = lab.b;
      }
    }
  } else if (totalPixels <= sampleCount) {
    for (let i = 0; i < totalPixels; i++) {
      const p = i * 4;
      const lab = rgbToOklab({
        r: data[p]!,
        g: data[p + 1]!,
        b: data[p + 2]!,
      });
      sampleL[i] = lab.L;
      sampleA[i] = lab.a;
      sampleB[i] = lab.b;
    }
  } else {
    // Stratified deterministic sampling across the full buffer to avoid scanline aliasing
    for (let i = 0; i < sampleCount; i++) {
      const start = Math.floor((i * totalPixels) / sampleCount);
      const end = Math.floor(((i + 1) * totalPixels) / sampleCount);
      const span = Math.max(1, end - start);
      const pixelIdx = Math.min(totalPixels - 1, start + Math.floor(rand() * span));
      const p = pixelIdx * 4;
      const lab = rgbToOklab({
        r: data[p]!,
        g: data[p + 1]!,
        b: data[p + 2]!,
      });
      sampleL[i] = lab.L;
      sampleA[i] = lab.a;
      sampleB[i] = lab.b;
    }
  }

  // k-means++ initialization in OKLab space
  const centL = new Float32Array(k);
  const centA = new Float32Array(k);
  const centB = new Float32Array(k);
  const minDistSq = new Float32Array(sampleCount);
  minDistSq.fill(Number.POSITIVE_INFINITY);

  const firstIdx = Math.min(sampleCount - 1, Math.floor(rand() * sampleCount));
  centL[0] = sampleL[firstIdx]!;
  centA[0] = sampleA[firstIdx]!;
  centB[0] = sampleB[firstIdx]!;

  for (let c = 1; c < k; c++) {
    const prevL = centL[c - 1]!;
    const prevA = centA[c - 1]!;
    const prevB = centB[c - 1]!;
    let totalDistSq = 0;
    let lastNonZeroIdx = 0;

    for (let i = 0; i < sampleCount; i++) {
      const dL = sampleL[i]! - prevL;
      const da = sampleA[i]! - prevA;
      const db = sampleB[i]! - prevB;
      const distSq = dL * dL + da * da + db * db;
      if (distSq < minDistSq[i]!) {
        minDistSq[i] = distSq;
      }
      const curMin = minDistSq[i]!;
      totalDistSq += curMin;
      if (curMin > 0) {
        lastNonZeroIdx = i;
      }
    }

    let chosenIdx = c % sampleCount;
    if (totalDistSq > 1e-12 && Number.isFinite(totalDistSq)) {
      const target = rand() * totalDistSq;
      let acc = 0;
      chosenIdx = lastNonZeroIdx;
      for (let i = 0; i < sampleCount; i++) {
        acc += minDistSq[i]!;
        if (acc >= target) {
          chosenIdx = i;
          break;
        }
      }
    }

    centL[c] = sampleL[chosenIdx]!;
    centA[c] = sampleA[chosenIdx]!;
    centB[c] = sampleB[chosenIdx]!;
  }

  // Lloyd iterations
  const assignments = new Int32Array(sampleCount);
  assignments.fill(-1);
  const sumL = new Float64Array(k);
  const sumA = new Float64Array(k);
  const sumB = new Float64Array(k);
  const counts = new Uint32Array(k);

  for (let iter = 0; iter < MAX_LLOYD_ITERATIONS; iter++) {
    sumL.fill(0);
    sumA.fill(0);
    sumB.fill(0);
    counts.fill(0);

    let changed = 0;
    let furthestIdx = 0;
    let furthestDistSq = -1;

    for (let i = 0; i < sampleCount; i++) {
      const sL = sampleL[i]!;
      const sA = sampleA[i]!;
      const sB = sampleB[i]!;

      let bestCluster = 0;
      let bestDistSq = Number.POSITIVE_INFINITY;

      for (let c = 0; c < k; c++) {
        const dL = sL - centL[c]!;
        const da = sA - centA[c]!;
        const db = sB - centB[c]!;
        const distSq = dL * dL + da * da + db * db;
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestCluster = c;
        }
      }

      if (assignments[i] !== bestCluster) {
        assignments[i] = bestCluster;
        changed++;
      }

      if (bestDistSq > furthestDistSq) {
        furthestDistSq = bestDistSq;
        furthestIdx = i;
      }

      sumL[bestCluster] = sumL[bestCluster]! + sL;
      sumA[bestCluster] = sumA[bestCluster]! + sA;
      sumB[bestCluster] = sumB[bestCluster]! + sB;
      counts[bestCluster] = counts[bestCluster]! + 1;
    }

    let maxShiftSq = 0;
    let reseededEmpty = false;

    for (let c = 0; c < k; c++) {
      const count = counts[c]!;
      if (count > 0) {
        const nextL = sumL[c]! / count;
        const nextA = sumA[c]! / count;
        const nextB = sumB[c]! / count;
        const dL = nextL - centL[c]!;
        const da = nextA - centA[c]!;
        const db = nextB - centB[c]!;
        const shiftSq = dL * dL + da * da + db * db;
        if (shiftSq > maxShiftSq) {
          maxShiftSq = shiftSq;
        }
        centL[c] = nextL;
        centA[c] = nextA;
        centB[c] = nextB;
      } else if (!reseededEmpty && furthestDistSq > 1e-12) {
        // Re-seed an empty cluster onto the highest-error sample when distinct colors remain
        centL[c] = sampleL[furthestIdx]!;
        centA[c] = sampleA[furthestIdx]!;
        centB[c] = sampleB[furthestIdx]!;
        reseededEmpty = true;
        maxShiftSq = Number.POSITIVE_INFINITY;
      }
    }

    if (changed === 0 || maxShiftSq < CONVERGENCE_EPS_SQ) {
      break;
    }
  }

  const results: Array<{ rgb: RGB; lum: number }> = [];
  for (let c = 0; c < k; c++) {
    const L = Number.isFinite(centL[c]!) ? centL[c]! : 0;
    const a = Number.isFinite(centA[c]!) ? centA[c]! : 0;
    const b = Number.isFinite(centB[c]!) ? centB[c]! : 0;
    const rgb = oklabToRgb({ L, a, b });
    results.push({ rgb, lum: relativeLuminance(rgb) });
  }

  results.sort((x, y) => {
    if (x.lum !== y.lum) return x.lum - y.lum;
    if (x.rgb.r !== y.rgb.r) return x.rgb.r - y.rgb.r;
    if (x.rgb.g !== y.rgb.g) return x.rgb.g - y.rgb.g;
    return x.rgb.b - y.rgb.b;
  });

  return results.map((entry) => rgbToHex(entry.rgb));
}
