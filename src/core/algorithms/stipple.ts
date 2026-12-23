import { relativeLuminance } from '../color';
import type {
  DitherOptions,
  PixelBuffer,
  RGB,
  StipplePoint,
  StippleResult,
} from '../types';

export type { StipplePoint, StippleResult };

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Selects the darkest ink index and lightest paper index from a palette.
 * For 2+ color equal-luminance palettes, uses distinct endpoints (0 and length - 1).
 */
export function selectStippleInkAndPaper(palette: RGB[]): {
  ink: number;
  paper: number;
} {
  if (!palette.length || palette.length > 256) {
    throw new RangeError('Expected 1 to 256 palette colors');
  }
  let ink = 0;
  let paper = 0;
  let minLum = relativeLuminance(palette[0]!);
  let maxLum = minLum;
  for (let i = 1; i < palette.length; i++) {
    const lum = relativeLuminance(palette[i]!);
    if (lum < minLum) {
      minLum = lum;
      ink = i;
    }
    if (lum >= maxLum) {
      maxLum = lum;
      paper = i;
    }
  }
  return { ink, paper };
}

/**
 * Approximate Euclidean Voronoi cells using Danielsson 4-pass sweeps (downward
 * L->R + R->L, upward R->L + L->R) with an intrusive per-cell linked list of
 * seeded sites so same-pixel collisions or subpixel offsets never orphan sites.
 */
function relax(
  { width, height, points }: StippleResult,
  weights: Float32Array,
  iterations: number,
) {
  const n = points.length;
  if (n === 0 || width <= 0 || height <= 0 || iterations <= 0) return;

  const stride = width + 2;
  const gridSize = stride * (height + 2);
  const owners = new Int32Array(gridSize);
  const head = new Int32Array(gridSize);
  const next = new Int32Array(n);

  // Structure-of-Arrays for hot-loop cache locality
  const px = new Float64Array(n);
  const py = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    px[i] = points[i]!.x;
    py[i] = points[i]!.y;
  }

  const mass = new Float64Array(n);
  const sumX = new Float64Array(n);
  const sumY = new Float64Array(n);

  const checkCandidate = (
    id: number,
    cx: number,
    cy: number,
    best: number,
    bestDist: number,
  ): [number, number] => {
    if (id < 0 || id === best) return [best, bestDist];
    const dx = px[id]! - cx;
    const dy = py[id]! - cy;
    const d = dx * dx + dy * dy;
    if (d < bestDist) return [id, d];
    return [best, bestDist];
  };

  for (let pass = 0; pass < iterations; pass++) {
    owners.fill(-1);
    head.fill(-1);
    mass.fill(0);
    sumX.fill(0);
    sumY.fill(0);

    // Stamp all sites into per-cell intrusive linked lists (no collision overwrites)
    for (let i = 0; i < n; i++) {
      const gx = Math.max(0, Math.min(width - 1, Math.floor(px[i]!)));
      const gy = Math.max(0, Math.min(height - 1, Math.floor(py[i]!)));
      const cell = (gy + 1) * stride + gx + 1;
      next[i] = head[cell]!;
      head[cell] = i;
    }

    // Alternate vertical sweep order across iterations to eliminate directional tie bias
    const verticalOrder = pass % 2 === 0 ? ([1, -1] as const) : ([-1, 1] as const);

    for (let vIdx = 0; vIdx < 2; vIdx++) {
      const dyStep = verticalOrder[vIdx]!;
      const yStart = dyStep > 0 ? 0 : height - 1;
      const yEnd = dyStep > 0 ? height : -1;
      const rowOffset = -dyStep * stride;

      for (let y = yStart; y !== yEnd; y += dyStep) {
        const cy = y + 0.5;
        const rowBase = (y + 1) * stride + 1;

        // Forward horizontal sweep along the row
        const xStartA = dyStep > 0 ? 0 : width - 1;
        const xEndA = dyStep > 0 ? width : -1;
        const dxStepA = dyStep;

        for (let x = xStartA; x !== xEndA; x += dxStepA) {
          const cell = rowBase + x;
          const cx = x + 0.5;
          let best = owners[cell]!;
          let bestDist = Infinity;
          if (best >= 0) {
            const dx = px[best]! - cx;
            const dy = py[best]! - cy;
            bestDist = dx * dx + dy * dy;
          }

          // Always test every site bucketed in this cell so subpixel sites cannot be annihilated
          for (let sid = head[cell]!; sid >= 0; sid = next[sid]!) {
            const dx = px[sid]! - cx;
            const dy = py[sid]! - cy;
            const d = dx * dx + dy * dy;
            if (d < bestDist) {
              best = sid;
              bestDist = d;
            }
          }

          // Test 4 causal neighbors (behind in row + 3 in previous row)
          [best, bestDist] = checkCandidate(owners[cell - dxStepA]!, cx, cy, best, bestDist);
          [best, bestDist] = checkCandidate(owners[cell + rowOffset - 1]!, cx, cy, best, bestDist);
          [best, bestDist] = checkCandidate(owners[cell + rowOffset]!, cx, cy, best, bestDist);
          [best, bestDist] = checkCandidate(owners[cell + rowOffset + 1]!, cx, cy, best, bestDist);

          owners[cell] = best;
        }

        // Reverse horizontal sweep along the same row (completes Danielsson 8SED)
        const xStartB = dyStep > 0 ? width - 1 : 0;
        const xEndB = dyStep > 0 ? -1 : width;
        const dxStepB = -dyStep;

        for (let x = xStartB; x !== xEndB; x += dxStepB) {
          const cell = rowBase + x;
          const cx = x + 0.5;
          let best = owners[cell]!;
          let bestDist = Infinity;
          if (best >= 0) {
            const dx = px[best]! - cx;
            const dy = py[best]! - cy;
            bestDist = dx * dx + dy * dy;
          }

          // Check opposite horizontal neighbor + adjacent cell's bucketed sites
          const neighborCell = cell - dxStepB;
          [best, bestDist] = checkCandidate(owners[neighborCell]!, cx, cy, best, bestDist);
          for (let sid = head[neighborCell]!; sid >= 0; sid = next[sid]!) {
            const dx = px[sid]! - cx;
            const dy = py[sid]! - cy;
            const d = dx * dx + dy * dy;
            if (d < bestDist) {
              best = sid;
              bestDist = d;
            }
          }

          owners[cell] = best;

          // Accumulate darkness-weighted centroids on the final vertical pass
          if (vIdx === 1 && best >= 0) {
            const w = weights[y * width + x]!;
            mass[best] = mass[best]! + w;
            sumX[best] = sumX[best]! + w * cx;
            sumY[best] = sumY[best]! + w * cy;
          }
        }
      }
    }

    for (let i = 0; i < n; i++) {
      const w = mass[i]!;
      if (w <= 0) continue;
      px[i] = sumX[i]! / w;
      py[i] = sumY[i]! / w;
    }
  }

  for (let i = 0; i < n; i++) {
    points[i]!.x = px[i]!;
    points[i]!.y = py[i]!;
  }
}

export function computeVoronoiStipples(
  { width, height, data }: PixelBuffer,
  {
    strength = 1,
    seed = 42,
    iterations = 5,
  }: { strength?: number; seed?: number; iterations?: number } = {},
): StippleResult {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const result: StippleResult = { width: safeW, height: safeH, points: [] };
  const totalPixels = safeW * safeH;
  if (totalPixels === 0 || data.length < totalPixels * 4) return result;

  const density = Math.min(2, Math.max(0, Number.isFinite(strength) ? strength : 1)) / 14;
  if (!density) return result;

  const random = mulberry32(seed);
  const weights = new Float32Array(totalPixels);
  const rgb = { r: 0, g: 0, b: 0 };
  const radius = Math.min(1.65, safeW / 2, safeH / 2);
  let darkest = 0;

  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4;
    const alpha = data[p + 3]! / 255;
    rgb.r = data[p]!;
    rgb.g = data[p + 1]!;
    rgb.b = data[p + 2]!;
    const w = (1 - relativeLuminance(rgb)) * alpha;
    weights[i] = w;
    if (weights[i]! > weights[darkest]!) darkest = i;
    if (random() < density * weights[i]!) {
      result.points.push({
        x: (i % safeW) + 0.5,
        y: Math.floor(i / safeW) + 0.5,
        radius,
      });
    }
  }

  // Preserve isolated marks even when the random sample misses every pixel.
  if (!result.points.length && weights[darkest]! > 0) {
    result.points.push({
      x: (darkest % safeW) + 0.5,
      y: Math.floor(darkest / safeW) + 0.5,
      radius,
    });
  }

  if (result.points.length) {
    relax(result, weights, Math.max(0, Math.min(100, Math.floor(iterations))));
  }
  return result;
}

export function runStippleDither(
  source: PixelBuffer,
  options: DitherOptions,
): { buffer: PixelBuffer; indices: Uint8Array; stipples: StippleResult } {
  const { palette } = options;
  const { ink, paper } = selectStippleInkAndPaper(palette);
  const stipples = computeVoronoiStipples(source, options);
  const { width, height, points } = stipples;
  const indices = new Uint8Array(width * height).fill(paper);

  for (const { x, y, radius } of points) {
    const rSq = radius * radius;
    const right = Math.min(width - 1, Math.floor(x + radius - 0.5));
    const bottom = Math.min(height - 1, Math.floor(y + radius - 0.5));
    for (let j = Math.max(0, Math.ceil(y - radius - 0.5)); j <= bottom; j++) {
      const dy = j + 0.5 - y;
      const dySq = dy * dy;
      for (let i = Math.max(0, Math.ceil(x - radius - 0.5)); i <= right; i++) {
        const dx = i + 0.5 - x;
        if (dx * dx + dySq <= rSq) {
          indices[j * width + i] = ink;
        }
      }
    }
  }

  const data = new Uint8ClampedArray(indices.length * 4);
  for (let i = 0; i < indices.length; i++) {
    const color = palette[indices[i]!]!;
    const p = i * 4;
    data[p] = color.r;
    data[p + 1] = color.g;
    data[p + 2] = color.b;
    data[p + 3] = source.data[p + 3]!;
  }
  return { buffer: { width, height, data }, indices, stipples };
}

export function exportStipplesToSvg(
  stipples: StippleResult,
  inkHex: string,
  paperHex: string,
  scale = 1,
): string {
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new RangeError('Expected a positive SVG scale');
  }
  if (
    !Number.isFinite(stipples.width) ||
    stipples.width < 0 ||
    !Number.isFinite(stipples.height) ||
    stipples.height < 0
  ) {
    throw new RangeError('Expected finite non-negative SVG dimensions');
  }
  const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
  if (!hex.test(inkHex) || !hex.test(paperHex)) {
    throw new Error('Expected hex colors');
  }

  const coord = (v: number) => Number((v * scale).toFixed(4));
  const width = coord(stipples.width);
  const height = coord(stipples.height);

  const circles: string[] = [];
  for (const { x, y, radius } of stipples.points) {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(radius) ||
      radius <= 0 ||
      x < 0 ||
      x > stipples.width ||
      y < 0 ||
      y > stipples.height
    ) {
      continue;
    }
    const r = coord(radius);
    if (r <= 0) continue;
    circles.push(`    <circle cx="${coord(x)}" cy="${coord(y)}" r="${r}"/>`);
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `  <rect width="${width}" height="${height}" fill="${paperHex}"/>`,
    `  <g fill="${inkHex}">`,
    ...circles,
    '  </g>',
    '</svg>',
  ].join('\n');
}
