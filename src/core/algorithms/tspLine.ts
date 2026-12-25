import type { StipplePoint, StippleResult } from '../types';

export interface TspTourResult {
  width: number;
  height: number;
  /** Visiting order: each entry indexes `points`, starting nearest to (0, 0). */
  order: Int32Array;
  /** Stipple points in their original (unsorted) order. */
  points: StipplePoint[];
  /** Drawn length in source pixels, including the closing edge of closed tours. */
  totalLength: number;
}

const DEFAULT_TWO_OPT_PASSES = 12;
/** Minimum gain per move, so floating-point noise can never cycle the search. */
const MIN_GAIN = 1e-9;

/** Uniform bucket grid (about one point per cell) in flat CSR arrays. */
interface PointGrid {
  minX: number;
  minY: number;
  cell: number;
  cols: number;
  rows: number;
  start: Int32Array;
  items: Int32Array;
  cellOf: Int32Array;
}

function buildGrid(px: Float64Array, py: Float64Array): PointGrid {
  const n = px.length;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, px[i]!);
    maxX = Math.max(maxX, px[i]!);
    minY = Math.min(minY, py[i]!);
    maxY = Math.max(maxY, py[i]!);
  }
  const w = maxX - minX;
  const h = maxY - minY;
  // The second term keeps (nearly) collinear inputs at O(n) cells.
  const cell = Math.max(Math.sqrt((w * h) / n), Math.max(w, h) / n) || 1;
  const cols = Math.floor(w / cell) + 1;
  const rows = Math.floor(h / cell) + 1;

  const start = new Int32Array(cols * rows + 1);
  const cellOf = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const c =
      Math.floor((py[i]! - minY) / cell) * cols + Math.floor((px[i]! - minX) / cell);
    cellOf[i] = c;
    start[c + 1] = start[c + 1]! + 1;
  }
  for (let c = 0; c < cols * rows; c++) start[c + 1] = start[c + 1]! + start[c]!;

  const items = new Int32Array(n);
  const cursor = start.slice();
  for (let i = 0; i < n; i++) {
    const c = cellOf[i]!;
    items[cursor[c]!] = i;
    cursor[c] = cursor[c]! + 1;
  }
  return { minX, minY, cell, cols, rows, start, items, cellOf };
}

function nearestNeighborTour(
  px: Float64Array,
  py: Float64Array,
  grid: PointGrid,
): Int32Array {
  const n = px.length;
  const { cell, cols, rows, start, cellOf } = grid;
  const order = new Int32Array(n);
  // Unvisited points of each cell occupy items[start[c]..end[c]).
  const items = grid.items.slice();
  const end = start.slice(1);

  let current = 0;
  let originDist = Infinity;
  for (let i = 0; i < n; i++) {
    const d = px[i]! * px[i]! + py[i]! * py[i]!;
    if (d < originDist) {
      originDist = d;
      current = i;
    }
  }

  for (let step = 0; ; step++) {
    order[step] = current;
    const home = cellOf[current]!;
    const last = end[home]! - 1;
    let slot = start[home]!;
    while (items[slot] !== current) slot++;
    items[slot] = items[last]!;
    end[home] = last;
    if (step === n - 1) return order;

    const x = px[current]!;
    const y = py[current]!;
    const gx = home % cols;
    const gy = (home - gx) / cols;
    let best = -1;
    let bestDist = Infinity;
    // Expand square rings; everything beyond ring r is at least r cells away.
    for (let r = 0; r < Math.max(cols, rows); r++) {
      const y1 = Math.min(rows - 1, gy + r);
      for (let cy = Math.max(0, gy - r); cy <= y1; cy++) {
        const fullRow = cy === gy - r || cy === gy + r;
        const stride = fullRow || r === 0 ? 1 : 2 * r;
        for (let cx = gx - r; cx <= gx + r; cx += stride) {
          if (cx < 0 || cx >= cols) continue;
          const c = cy * cols + cx;
          for (let k = start[c]!; k < end[c]!; k++) {
            const id = items[k]!;
            const dx = px[id]! - x;
            const dy = py[id]! - y;
            const d = dx * dx + dy * dy;
            if (d < bestDist || (d === bestDist && id < best)) {
              best = id;
              bestDist = d;
            }
          }
        }
      }
      if (bestDist < (r * cell) ** 2) break;
    }
    current = best;
  }
}

/**
 * 2-opt restricted, without loss, to nearby candidates: replacing edges ab + cd
 * by ac + bd can only shorten the tour if |ac| < |ab| or |bd| < |cd|. Searching
 * that radius around each point, along both its outgoing and incoming edge,
 * therefore finds every improving move. Any two properly crossing edges admit
 * one, so a pass that finds nothing proves the tour is free of crossings.
 */
function twoOpt(
  px: Float64Array,
  py: Float64Array,
  grid: PointGrid,
  order: Int32Array,
  closed: boolean,
  maxPasses: number,
): void {
  const n = order.length;
  const { minX, minY, cell, cols, rows, start, items } = grid;
  const pos = new Int32Array(n);
  for (let i = 0; i < n; i++) pos[order[i]!] = i;

  const dist = (a: number, b: number): number => {
    const dx = px[a]! - px[b]!;
    const dy = py[a]! - py[b]!;
    return Math.sqrt(dx * dx + dy * dy);
  };
  /** Tour neighbour of position i in direction dir, or -1 past an open end. */
  const adjacent = (i: number, dir: number): number => {
    const j = i + dir;
    if (j >= 0 && j < n) return order[j]!;
    return closed ? order[j < 0 ? n - 1 : 0]! : -1;
  };

  /** Applies the best improving move on the edge leaving `a` towards `dir`. */
  const improve = (a: number, dir: number): boolean => {
    const i = pos[a]!;
    const b = adjacent(i, dir);
    if (b < 0) return false;
    const ab = dist(a, b);
    const abSq = ab * ab;
    const ax = px[a]!;
    const ay = py[a]!;
    const x0 = Math.max(0, Math.floor((ax - ab - minX) / cell));
    const x1 = Math.min(cols - 1, Math.floor((ax + ab - minX) / cell));
    const y0 = Math.max(0, Math.floor((ay - ab - minY) / cell));
    const y1 = Math.min(rows - 1, Math.floor((ay + ab - minY) / cell));
    let bestGain = MIN_GAIN;
    let bestJ = -1;

    for (let cy = y0; cy <= y1; cy++) {
      const rowEnd = start[cy * cols + x1 + 1]!;
      for (let k = start[cy * cols + x0]!; k < rowEnd; k++) {
        const c = items[k]!;
        const dx = px[c]! - ax;
        const dy = py[c]! - ay;
        const acSq = dx * dx + dy * dy;
        if (acSq >= abSq || c === a) continue;
        const d = adjacent(pos[c]!, dir);
        if (d < 0) continue;
        const gain = ab - Math.sqrt(acSq) + dist(c, d) - dist(b, d);
        if (gain > bestGain) {
          bestGain = gain;
          bestJ = pos[c]!;
        }
      }
    }
    if (bestJ < 0) return false;

    let lo = Math.min(i, bestJ) + (dir > 0 ? 1 : 0);
    let hi = Math.max(i, bestJ) - (dir > 0 ? 0 : 1);
    while (lo < hi) {
      const left = order[lo]!;
      const right = order[hi]!;
      order[lo] = right;
      pos[right] = lo++;
      order[hi] = left;
      pos[left] = hi--;
    }
    return true;
  };

  for (let pass = 0; pass < maxPasses; pass++) {
    let improved = false;
    for (let a = 0; a < n; a++) {
      while (improve(a, 1) || improve(a, -1)) improved = true;
    }
    if (!improved) return;
  }
}

/**
 * Orders stipple points into one short continuous line: nearest-neighbour from
 * the point closest to (0, 0), then up to `maxTwoOptPasses` 2-opt passes that
 * stop early once no move helps. A tour that converges has no crossings; a cap
 * too low to converge may leave some.
 *
 * Solve with the same `closed` value used for export: the closing edge is only
 * optimised (and counted in `totalLength`) when `closed` is true.
 */
export function solveStippleTsp(
  stipples: StippleResult,
  options: { maxTwoOptPasses?: number; closed?: boolean } = {},
): TspTourResult {
  const { maxTwoOptPasses = DEFAULT_TWO_OPT_PASSES, closed = false } = options;
  if (Number.isNaN(maxTwoOptPasses) || maxTwoOptPasses < 0) {
    throw new RangeError('Expected a non-negative 2-opt pass count');
  }
  const { width, height } = stipples;
  const points = stipples.points.slice();
  const n = points.length;
  if (n === 0) {
    return { width, height, order: new Int32Array(0), points, totalLength: 0 };
  }

  const px = new Float64Array(n);
  const py = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const { x, y } = points[i]!;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError('Expected finite stipple coordinates');
    }
    px[i] = x;
    py[i] = y;
  }

  const grid = buildGrid(px, py);
  let order = nearestNeighborTour(px, py, grid);
  if (n > 3) {
    const first = order[0]!;
    twoOpt(px, py, grid, order, closed, Math.floor(maxTwoOptPasses));
    // Closed moves may shift the seam; rotate the starting point back to front.
    const shift = order.indexOf(first);
    if (shift > 0) {
      const rotated = new Int32Array(n);
      rotated.set(order.subarray(shift));
      rotated.set(order.subarray(0, shift), n - shift);
      order = rotated;
    }
  }

  let totalLength = 0;
  // Closing a two-point line would only retrace it, so it is never drawn.
  for (let i = closed && n > 2 ? 0 : 1; i < n; i++) {
    const a = order[i === 0 ? n - 1 : i - 1]!;
    const b = order[i]!;
    const dx = px[a]! - px[b]!;
    const dy = py[a]! - py[b]!;
    totalLength += Math.sqrt(dx * dx + dy * dy);
  }
  return { width, height, order, points, totalLength };
}

/**
 * Serialises a tour as one continuous stroked path. `strokeWidth` is in source
 * pixels and grows with `scale`, like the coordinates. An empty tour yields
 * just the paper; a single point yields a zero-length segment (a round dot).
 */
export function exportTspToSvg(
  tour: TspTourResult,
  strokeHex: string,
  paperHex: string,
  options: { scale?: number; strokeWidth?: number; closed?: boolean } = {},
): string {
  const { scale = 1, strokeWidth = 1, closed = false } = options;
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new RangeError('Expected a positive SVG scale');
  }
  if (!Number.isFinite(strokeWidth) || strokeWidth <= 0) {
    throw new RangeError('Expected a positive SVG stroke width');
  }
  if (
    !Number.isFinite(tour.width) ||
    tour.width < 0 ||
    !Number.isFinite(tour.height) ||
    tour.height < 0
  ) {
    throw new RangeError('Expected finite non-negative SVG dimensions');
  }
  const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
  if (!hex.test(strokeHex) || !hex.test(paperHex)) {
    throw new Error('Expected hex colors');
  }

  const coord = (v: number) => Number((v * scale).toFixed(4));
  const width = coord(tour.width);
  const height = coord(tour.height);

  const vertices: string[] = [];
  for (const index of tour.order) {
    const point = tour.points[index];
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      throw new RangeError('Expected tour entries to reference finite points');
    }
    vertices.push(`${coord(point.x)} ${coord(point.y)}`);
  }
  if (vertices.length === 1) vertices.push(vertices[0]!);

  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `  <rect width="${width}" height="${height}" fill="${paperHex}"/>`,
  ];
  if (vertices.length) {
    const d = `M${vertices.join(' L')}${closed && vertices.length > 2 ? ' Z' : ''}`;
    // Never round a hairline down to an invisible zero-width stroke.
    const w = Math.max(0.0001, coord(strokeWidth));
    lines.push(
      `  <path fill="none" stroke="${strokeHex}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>`,
    );
  }
  lines.push('</svg>');
  return lines.join('\n');
}
