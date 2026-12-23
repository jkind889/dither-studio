import { relativeLuminance } from '../color';
import type { DitherOptions, PixelBuffer } from '../types';

export interface StipplePoint {
  x: number;
  y: number;
  radius: number;
}

export interface StippleResult {
  width: number;
  height: number;
  points: StipplePoint[];
}

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Approximate Euclidean Voronoi cells by propagating site IDs in two
 * opposing sweeps. Compare distances to the actual subpixel sites, not
 * accumulated grid distances. A one-pixel border supplies empty neighbors. */
function relax(
  { width, height, points }: StippleResult,
  weights: Float32Array,
  iterations: number,
) {
  const stride = width + 2;
  const owners = new Int32Array(stride * (height + 2));
  const neighbors = [-1, -stride - 1, -stride, -stride + 1];
  const mass = new Float64Array(points.length);
  const sumX = new Float64Array(points.length);
  const sumY = new Float64Array(points.length);

  for (let pass = 0; pass < iterations; pass++) {
    owners.fill(-1);
    mass.fill(0);
    sumX.fill(0);
    sumY.fill(0);
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      owners[(Math.floor(p.y) + 1) * stride + Math.floor(p.x) + 1] = i;
    }

    for (const step of [1, -1]) {
      for (let y = step > 0 ? 0 : height - 1; y >= 0 && y < height; y += step) {
        for (let x = step > 0 ? 0 : width - 1; x >= 0 && x < width; x += step) {
          const cell = (y + 1) * stride + x + 1;
          const cx = x + 0.5;
          const cy = y + 0.5;
          let best = owners[cell]!;
          const site = points[best];
          let distance = site ? (site.x - cx) ** 2 + (site.y - cy) ** 2 : Infinity;
          for (let k = 0; k < neighbors.length; k++) {
            const id = owners[cell + step * neighbors[k]!]!;
            if (id < 0 || id === best) continue;
            const p = points[id]!;
            const d = (p.x - cx) ** 2 + (p.y - cy) ** 2;
            if (d < distance) {
              best = id;
              distance = d;
            }
          }
          owners[cell] = best;
          if (step < 0) {
            const w = weights[y * width + x]!;
            mass[best] = mass[best]! + w;
            sumX[best] = sumX[best]! + w * cx;
            sumY[best] = sumY[best]! + w * cy;
          }
        }
      }
    }
    for (let i = 0; i < points.length; i++) {
      const w = mass[i]!;
      if (w === 0) continue;
      points[i]!.x = sumX[i]! / w;
      points[i]!.y = sumY[i]! / w;
    }
  }
}

export function computeVoronoiStipples(
  { width, height, data }: PixelBuffer,
  { strength = 1, seed = 42, iterations = 5 }: { strength?: number; seed?: number; iterations?: number } = {},
): StippleResult {
  const result: StippleResult = { width, height, points: [] };
  const density = Math.min(2, Math.max(0, strength)) / 14;
  if (!density) return result;

  const random = mulberry32(seed);
  const weights = new Float32Array(width * height);
  const rgb = { r: 0, g: 0, b: 0 };
  const radius = Math.min(1.65, width / 2, height / 2);
  let darkest = 0;
  for (let i = 0; i < weights.length; i++) {
    rgb.r = data[i * 4]!;
    rgb.g = data[i * 4 + 1]!;
    rgb.b = data[i * 4 + 2]!;
    const w = 1 - relativeLuminance(rgb);
    weights[i] = w;
    if (weights[i]! > weights[darkest]!) darkest = i;
    if (random() < density * w) {
      result.points.push({ x: i % width + 0.5, y: Math.floor(i / width) + 0.5, radius });
    }
  }
  // Preserve isolated marks even when the random sample misses every pixel.
  if (!result.points.length && weights[darkest]! > 0) {
    result.points.push({ x: darkest % width + 0.5, y: Math.floor(darkest / width) + 0.5, radius });
  }
  if (result.points.length) relax(result, weights, Math.min(100, Math.floor(iterations)));
  return result;
}

export function runStippleDither(source: PixelBuffer, options: DitherOptions) {
  const { palette } = options;
  if (!palette.length || palette.length > 256) throw new RangeError('Expected 1 to 256 palette colors');
  const luminance = palette.map(relativeLuminance);
  const ink = luminance.indexOf(Math.min(...luminance));
  const paper = luminance.indexOf(Math.max(...luminance));
  const { width, height, points } = computeVoronoiStipples(source, options);
  const indices = new Uint8Array(width * height).fill(paper);
  for (const { x, y, radius } of points) {
    const right = Math.min(width - 1, Math.floor(x + radius - 0.5));
    const bottom = Math.min(height - 1, Math.floor(y + radius - 0.5));
    for (let j = Math.max(0, Math.ceil(y - radius - 0.5)); j <= bottom; j++) {
      for (let i = Math.max(0, Math.ceil(x - radius - 0.5)); i <= right; i++) {
        if ((i + 0.5 - x) ** 2 + (j + 0.5 - y) ** 2 <= radius ** 2) {
          indices[j * width + i] = ink;
        }
      }
    }
  }
  const data = new Uint8ClampedArray(indices.length * 4);
  for (let i = 0; i < indices.length; i++) {
    const color = palette[indices[i]!]!;
    data[i * 4] = color.r;
    data[i * 4 + 1] = color.g;
    data[i * 4 + 2] = color.b;
    data[i * 4 + 3] = 255;
  }
  return { buffer: { width, height, data }, indices };
}

export function exportStipplesToSvg(
  stipples: StippleResult, inkHex: string, paperHex: string, scale = 1,
): string {
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('Expected a positive SVG scale');
  const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
  if (!hex.test(inkHex) || !hex.test(paperHex)) throw new Error('Expected hex colors');
  const width = stipples.width * scale;
  const height = stipples.height * scale;
  const coord = (v: number) => Number((v * scale).toFixed(4));
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `  <rect width="${width}" height="${height}" fill="${paperHex}"/>`,
    `  <g fill="${inkHex}">`,
    ...stipples.points.map(({ x, y, radius }) =>
      `    <circle cx="${coord(x)}" cy="${coord(y)}" r="${coord(radius)}"/>`),
    '  </g>',
    '</svg>',
  ].join('\n');
}
