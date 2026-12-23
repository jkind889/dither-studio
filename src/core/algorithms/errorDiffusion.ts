import { compilePalette, findNearestColorIndex } from '../color';
import type { DitherOptions, PixelBuffer } from '../types';

export interface DiffusionTap {
  dx: number;
  dy: number;
  weight: number;
}

export interface DiffusionKernel {
  divisor: number;
  taps: DiffusionTap[];
}

export const DIFFUSION_KERNELS: Record<
  'floyd-steinberg' | 'atkinson' | 'stucki' | 'jarvis-judice-ninke',
  DiffusionKernel
> = {
  'floyd-steinberg': {
    divisor: 16,
    taps: [
      { dx: 1, dy: 0, weight: 7 },
      { dx: -1, dy: 1, weight: 3 },
      { dx: 0, dy: 1, weight: 5 },
      { dx: 1, dy: 1, weight: 1 },
    ],
  },
  // Classic Macintosh Bill Atkinson kernel: intentionally diffuses 6/8 (75%)
  // for crisp high-contrast highlights and shadows.
  atkinson: {
    divisor: 8,
    taps: [
      { dx: 1, dy: 0, weight: 1 },
      { dx: 2, dy: 0, weight: 1 },
      { dx: -1, dy: 1, weight: 1 },
      { dx: 0, dy: 1, weight: 1 },
      { dx: 1, dy: 1, weight: 1 },
      { dx: 0, dy: 2, weight: 1 },
    ],
  },
  stucki: {
    divisor: 42,
    taps: [
      { dx: 1, dy: 0, weight: 8 },
      { dx: 2, dy: 0, weight: 4 },
      { dx: -2, dy: 1, weight: 2 },
      { dx: -1, dy: 1, weight: 4 },
      { dx: 0, dy: 1, weight: 8 },
      { dx: 1, dy: 1, weight: 4 },
      { dx: 2, dy: 1, weight: 2 },
      { dx: -2, dy: 2, weight: 1 },
      { dx: -1, dy: 2, weight: 2 },
      { dx: 0, dy: 2, weight: 4 },
      { dx: 1, dy: 2, weight: 2 },
      { dx: 2, dy: 2, weight: 1 },
    ],
  },
  'jarvis-judice-ninke': {
    divisor: 48,
    taps: [
      { dx: 1, dy: 0, weight: 7 },
      { dx: 2, dy: 0, weight: 5 },
      { dx: -2, dy: 1, weight: 3 },
      { dx: -1, dy: 1, weight: 5 },
      { dx: 0, dy: 1, weight: 7 },
      { dx: 1, dy: 1, weight: 5 },
      { dx: 2, dy: 1, weight: 3 },
      { dx: -2, dy: 2, weight: 1 },
      { dx: -1, dy: 2, weight: 3 },
      { dx: 0, dy: 2, weight: 5 },
      { dx: 1, dy: 2, weight: 3 },
      { dx: 2, dy: 2, weight: 1 },
    ],
  },
};

export function runErrorDiffusion(
  source: PixelBuffer,
  kernelName: keyof typeof DIFFUSION_KERNELS,
  options: DitherOptions,
): { buffer: PixelBuffer; indices: Uint8Array } {
  const { width, height, data } = source;
  const work = new Float32Array(width * height * 3);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
    work[j] = data[i]!;
    work[j + 1] = data[i + 1]!;
    work[j + 2] = data[i + 2]!;
  }

  const out = new Uint8ClampedArray(width * height * 4);
  const indices = new Uint8Array(width * height);
  const compiled = compilePalette(options.palette);
  const kernel = DIFFUSION_KERNELS[kernelName];
  const strength = options.strength;

  for (let y = 0; y < height; y++) {
    const reverse = options.serpentine && y % 2 === 1;
    const xStart = reverse ? width - 1 : 0;
    const xEnd = reverse ? -1 : width;
    const xStep = reverse ? -1 : 1;
    const dir = reverse ? -1 : 1;

    for (let x = xStart; x !== xEnd; x += xStep) {
      const i = y * width + x;
      const wIdx = i * 3;
      const oldR = work[wIdx]!;
      const oldG = work[wIdx + 1]!;
      const oldB = work[wIdx + 2]!;

      const idx = findNearestColorIndex(
        oldR,
        oldG,
        oldB,
        compiled,
        options.useOklab,
      );
      indices[i] = idx;

      const c = options.palette[idx]!;
      const p = i * 4;
      out[p] = c.r;
      out[p + 1] = c.g;
      out[p + 2] = c.b;
      out[p + 3] = data[p + 3]!;

      const errR = (oldR - c.r) * strength;
      const errG = (oldG - c.g) * strength;
      const errB = (oldB - c.b) * strength;

      for (let t = 0; t < kernel.taps.length; t++) {
        const tap = kernel.taps[t]!;
        const nx = x + tap.dx * dir;
        const ny = y + tap.dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = (ny * width + nx) * 3;
        const factor = tap.weight / kernel.divisor;
        work[nIdx] = work[nIdx]! + errR * factor;
        work[nIdx + 1] = work[nIdx + 1]! + errG * factor;
        work[nIdx + 2] = work[nIdx + 2]! + errB * factor;
      }
    }
  }

  return { buffer: { width, height, data: out }, indices };
}
