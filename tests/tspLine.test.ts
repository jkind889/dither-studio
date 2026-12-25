import { describe, expect, it } from 'vitest';
import { computeVoronoiStipples } from '../src/core/algorithms/stipple';
import {
  exportTspToSvg,
  solveStippleTsp,
  type TspTourResult,
} from '../src/core/algorithms/tspLine';
import type { StippleResult } from '../src/core/types';

function stipples(coords: [number, number][], width = 20, height = 20): StippleResult {
  return { width, height, points: coords.map(([x, y]) => ({ x, y, radius: 1 })) };
}

function randomStipples(count: number, size: number, seed = 1): StippleResult {
  let s = seed;
  const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  return stipples(
    Array.from({ length: count }, () => [random() * size, random() * size]),
    size,
    size,
  );
}

function gradient(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data.fill(((i % width) / width) * 255, i * 4, i * 4 + 3);
    data[i * 4 + 3] = 255;
  }
  return { width, height, data };
}

/** Brute-force count of properly crossing edge pairs, independent of the solver. */
function countCrossings({ order, points }: TspTourResult, closed = false): number {
  const p = Array.from(order, i => points[i]!);
  if (closed) p.push(p[0]!);
  const side = (a: number, b: number, c: number) =>
    Math.sign(
      (p[b]!.x - p[a]!.x) * (p[c]!.y - p[a]!.y) - (p[b]!.y - p[a]!.y) * (p[c]!.x - p[a]!.x),
    );
  let count = 0;
  for (let i = 0; i + 1 < p.length; i++) {
    for (let j = i + 2; j + 1 < p.length; j++) {
      if (
        side(i, i + 1, j) * side(i, i + 1, j + 1) < 0 &&
        side(j, j + 1, i) * side(j, j + 1, i + 1) < 0
      ) count++;
    }
  }
  return count;
}

function expectPermutation(tour: TspTourResult) {
  expect(Array.from(tour.order).sort((a, b) => a - b)).toEqual(tour.points.map((_, i) => i));
}

// Nearest neighbour walks 0-1-2-3, so edge 0-1 crosses edge 2-3.
const figureEight = stipples([[5, 5], [12, 12], [2, 15], [15, 2]]);

describe('single-line TSP solver', () => {
  it.each([false, true])('visits every point once without crossings (closed: %s)', closed => {
    for (const input of [
      randomStipples(500, 200),
      randomStipples(2000, 400, 7),
      computeVoronoiStipples(gradient(160, 120)),
      computeVoronoiStipples(gradient(120, 90), { iterations: 0 }),
    ]) {
      const tour = solveStippleTsp(input, { closed });
      expectPermutation(tour);
      expect(countCrossings(tour, closed)).toBe(0);
    }
  });

  it('starts nearest to the origin and breaks ties by index', () => {
    const ties = stipples([[9, 9], [2, 1], [1, 2], [1, 1], [1, 1]]);
    expect(Array.from(solveStippleTsp(ties, { maxTwoOptPasses: 0 }).order)).toEqual([3, 4, 1, 2, 0]);
    for (const closed of [false, true]) {
      expect(solveStippleTsp(ties, { closed }).order[0]).toBe(3);
    }
  });

  it('builds the same nearest-neighbour tour as a brute-force search', () => {
    // Integer coordinates produce many exact distance ties and duplicates.
    const input = randomStipples(400, 25, 3);
    for (const p of input.points) {
      p.x = Math.floor(p.x);
      p.y = Math.floor(p.y);
    }
    const left = new Set(input.points.keys());
    const expected: number[] = [];
    let from = { x: 0, y: 0 };
    while (left.size) {
      let best = -1;
      let bestDist = Infinity;
      for (const i of left) {
        const p = input.points[i]!;
        const d = (p.x - from.x) ** 2 + (p.y - from.y) ** 2;
        if (d < bestDist) {
          best = i;
          bestDist = d;
        }
      }
      left.delete(best);
      expected.push(best);
      from = input.points[best]!;
    }
    expect(Array.from(solveStippleTsp(input, { maxTwoOptPasses: 0 }).order)).toEqual(expected);
    expectPermutation(solveStippleTsp(input));
  });

  it.each([false, true])('uncrosses a four-point figure eight (closed: %s)', closed => {
    const raw = solveStippleTsp(figureEight, { maxTwoOptPasses: 0, closed });
    const tour = solveStippleTsp(figureEight, { closed });
    expect(Array.from(raw.order)).toEqual([0, 1, 2, 3]);
    expect(countCrossings(raw, closed)).toBe(1);
    expect(countCrossings(tour, closed)).toBe(0);
    expect(tour.totalLength).toBeLessThan(raw.totalLength);
    expectPermutation(tour);
  });

  it('never lengthens the tour as passes increase', () => {
    const input = randomStipples(800, 300, 11);
    let previous = Infinity;
    for (const maxTwoOptPasses of [0, 1, 2, 4, 12]) {
      const { totalLength } = solveStippleTsp(input, { maxTwoOptPasses });
      expect(totalLength).toBeLessThanOrEqual(previous);
      previous = totalLength;
    }
  });

  it('is deterministic and leaves its input untouched', () => {
    const input = randomStipples(600, 150, 5);
    const before = structuredClone(input);
    expect(solveStippleTsp(input)).toEqual(solveStippleTsp(input));
    expect(input).toEqual(before);
  });

  it('handles 0, 1, 2 and 3 points', () => {
    for (const closed of [false, true]) {
      const solve = (coords: [number, number][]) => solveStippleTsp(stipples(coords), { closed });
      expect(solve([])).toMatchObject({ width: 20, height: 20, points: [], totalLength: 0 });
      expect(solve([]).order).toHaveLength(0);
      expect(Array.from(solve([[3, 4]]).order)).toEqual([0]);
      expect(solve([[3, 4]]).totalLength).toBe(0);
      expect(Array.from(solve([[3, 4], [0, 0]]).order)).toEqual([1, 0]);
      expect(solve([[3, 4], [0, 0]]).totalLength).toBe(5);
      expect(solve([[0, 0], [3, 0], [3, 4]]).totalLength).toBe(closed ? 12 : 7);
    }
  });

  it('handles coincident and collinear points', () => {
    const same = solveStippleTsp(stipples(Array.from({ length: 50 }, () => [2, 2])));
    expectPermutation(same);
    expect(same.totalLength).toBe(0);
    const line = solveStippleTsp(
      stipples(Array.from({ length: 50 }, (_, i) => [2, (i * 17) % 50]), 50, 50),
    );
    expectPermutation(line);
    expect(line.totalLength).toBe(49);
  });

  it('rejects non-finite coordinates and invalid pass counts', () => {
    expect(() => solveStippleTsp(stipples([[NaN, 1]]))).toThrow(RangeError);
    expect(() => solveStippleTsp(stipples([[1, Infinity]]))).toThrow(RangeError);
    expect(() => solveStippleTsp(figureEight, { maxTwoOptPasses: -1 })).toThrow(RangeError);
    expect(() => solveStippleTsp(figureEight, { maxTwoOptPasses: NaN })).toThrow(RangeError);
  });

  it('solves about 2,000 Voronoi stipples quickly', () => {
    const input = computeVoronoiStipples(gradient(240, 200));
    expect(input.points.length).toBeGreaterThan(1500);
    solveStippleTsp(input); // warm up the JIT
    const start = performance.now();
    const tour = solveStippleTsp(input);
    const elapsed = performance.now() - start;
    console.info(`TSP: ${input.points.length} points in ${elapsed.toFixed(1)} ms`);
    expectPermutation(tour);
    // Generous ceiling for loaded CI machines; the design target is 100 ms.
    expect(elapsed).toBeLessThan(500);
  });
});

describe('single-line TSP SVG export', () => {
  const tour = solveStippleTsp(stipples([[1.123456, 2], [5, 2], [5, 8]], 10, 12));

  it('emits one scaled, rounded path on a paper rectangle', () => {
    expect(exportTspToSvg(tour, '#123', '#fdf6e3', { scale: 2, strokeWidth: 0.5 })).toBe(
      [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 24" width="20" height="24">',
        '  <rect width="20" height="24" fill="#fdf6e3"/>',
        '  <path fill="none" stroke="#123" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" d="M2.2469 4 L10 4 L10 16"/>',
        '</svg>',
      ].join('\n'),
    );
  });

  it('closes the path only on request', () => {
    expect(exportTspToSvg(tour, '#000', '#fff')).toContain('d="M1.1235 2 L5 2 L5 8"');
    expect(exportTspToSvg(tour, '#000', '#fff', { closed: true })).toContain('L5 8 Z"');
  });

  it('draws every point of a large tour in a single path', () => {
    const svg = exportTspToSvg(solveStippleTsp(randomStipples(300, 100)), '#000', '#fff');
    expect(svg.match(/<path/g)).toHaveLength(1);
    expect(svg.match(/M/g)).toHaveLength(1);
    expect(svg.match(/L/g)).toHaveLength(299);
  });

  it('handles 0, 1 and 2 points', () => {
    const svg = (coords: [number, number][]) =>
      exportTspToSvg(solveStippleTsp(stipples(coords)), '#000', '#fff', { closed: true });
    expect(svg([])).toContain('<rect');
    expect(svg([])).not.toContain('<path');
    expect(svg([[3, 4]])).toContain('d="M3 4 L3 4"');
    expect(svg([[3, 4], [0, 0]])).toContain('d="M0 0 L3 4"');
  });

  it('rejects invalid colors, scales, stroke widths, dimensions and tours', () => {
    for (const bad of ['red', '#12', '#12345g', '"/><script>']) {
      expect(() => exportTspToSvg(tour, bad, '#fff')).toThrow('hex');
      expect(() => exportTspToSvg(tour, '#fff', bad)).toThrow('hex');
    }
    for (const bad of [0, -1, NaN, Infinity]) {
      expect(() => exportTspToSvg(tour, '#000', '#fff', { scale: bad })).toThrow('scale');
      expect(() => exportTspToSvg(tour, '#000', '#fff', { strokeWidth: bad })).toThrow('stroke width');
    }
    for (const bad of [-1, NaN, Infinity]) {
      expect(() => exportTspToSvg({ ...tour, width: bad }, '#000', '#fff')).toThrow('dimensions');
      expect(() => exportTspToSvg({ ...tour, height: bad }, '#000', '#fff')).toThrow('dimensions');
    }
    expect(() => exportTspToSvg({ ...tour, order: Int32Array.of(9) }, '#000', '#fff')).toThrow(RangeError);
  });
});
