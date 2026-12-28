import { compilePalette, rgbToOklab } from '../color';
import type { DitherOptions, PixelBuffer } from '../types';

/** Solved colors kept at once. A power of two, so a color's slot is a cheap bit mask. */
const CACHE_SLOTS = 4096;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/**
 * How many dots to plan for a grid: one per square, or one per tone when every tone covers equally
 * many squares. A grid of one tone therefore plans a single dot, the nearest ink.
 */
export function planLength(matrix: Float32Array): number {
  const counts = new Map<number, number>();
  for (const nudge of matrix) counts.set(nudge, (counts.get(nudge) ?? 0) + 1);
  return matrix.length / [...counts.values()].reduce(gcd);
}

/**
 * Thomas Knoll's pattern dithering, on any size x size grid of nudges in [-0.5, +0.5].
 *
 * Plain ordered dithering makes a pixel lighter or darker and takes the nearest ink, so it mixes
 * inks of similar lightness badly. This plans the mix first: a list of inks that average to the
 * pixel's color, sorted dark to light. The grid then only decides which of them the pixel gets.
 *
 * Colors are averaged in the space they are matched in, OKLab or sRGB. Strength scales how much of
 * the error so far each next ink makes up for, so 0 is plain nearest color.
 */
export function runKnollDither(
  source: PixelBuffer,
  matrix: Float32Array,
  size: number,
  options: DitherOptions,
): { buffer: PixelBuffer; indices: Uint8Array } {
  const { width, height, data } = source;
  const { palette, strength, useOklab } = options;
  const out = new Uint8ClampedArray(width * height * 4);
  const indices = new Uint8Array(width * height);
  const slide = Math.floor((options.patternPhase ?? 0) * size);

  const inkCount = palette.length;
  const { lab } = compilePalette(palette);
  const inks = new Float64Array(inkCount * 3);
  for (let k = 0; k < inkCount; k++) {
    const { L, a, b } = lab[k]!;
    const { r, g, b: blue } = palette[k]!;
    inks.set(useOklab ? [L, a, b] : [r, g, blue], k * 3);
  }
  const darkToLight = Uint8Array.from(palette.keys()).sort((a, b) => lab[a]!.L - lab[b]!.L);

  const dots = planLength(matrix);
  const picks = Uint8Array.from(matrix, (nudge) =>
    Math.max(0, Math.min(dots - 1, Math.floor((nudge + 0.5) * dots))),
  );

  // Neighboring pixels often share a color, and the plan depends on nothing else.
  const cachedColor = new Int32Array(CACHE_SLOTS).fill(-1);
  const plans = new Uint8Array(CACHE_SLOTS * dots);
  const uses = new Uint16Array(inkCount);

  const solve = (r: number, g: number, b: number, start: number) => {
    let x = r;
    let y = g;
    let z = b;
    if (useOklab) {
      const target = rgbToOklab({ r, g, b });
      x = target.L;
      y = target.a;
      z = target.b;
    }
    let errX = 0;
    let errY = 0;
    let errZ = 0;
    uses.fill(0);
    for (let n = 0; n < dots; n++) {
      // Left unclamped: a color no mix can reach then still gets the closest mix.
      const wantX = x + errX * strength;
      const wantY = y + errY * strength;
      const wantZ = z + errZ * strength;
      let best = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let k = 0, q = 0; k < inkCount; k++, q += 3) {
        const dx = wantX - inks[q]!;
        const dy = wantY - inks[q + 1]!;
        const dz = wantZ - inks[q + 2]!;
        const dist = dx * dx + dy * dy + dz * dz;
        if (dist < bestDist) {
          bestDist = dist;
          best = k;
        }
      }
      uses[best]!++;
      errX += x - inks[best * 3]!;
      errY += y - inks[best * 3 + 1]!;
      errZ += z - inks[best * 3 + 2]!;
    }
    let at = start;
    for (const ink of darkToLight) {
      const end = at + uses[ink]!;
      plans.fill(ink, at, end);
      at = end;
    }
  };

  for (let y = 0; y < height; y++) {
    const row = (y % size) * size;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = i * 4;
      const r = data[p]!;
      const g = data[p + 1]!;
      const b = data[p + 2]!;
      const color = (r << 16) | (g << 8) | b;
      const slot = (Math.imul(color, 0x9e3779b1) >>> 16) & (CACHE_SLOTS - 1);
      const start = slot * dots;
      if (cachedColor[slot] !== color) {
        solve(r, g, b, start);
        cachedColor[slot] = color;
      }

      const idx = plans[start + picks[row + ((x + slide) % size)]!]!;
      indices[i] = idx;
      const c = palette[idx]!;
      out[p] = c.r;
      out[p + 1] = c.g;
      out[p + 2] = c.b;
      out[p + 3] = data[p + 3]!;
    }
  }

  return { buffer: { width, height, data: out }, indices };
}
