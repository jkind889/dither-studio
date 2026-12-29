import { relativeLuminance } from './color';
import type { PixelBuffer, RGB } from './types';

/** Glowing pictures are drawn this many times larger, so the light can be softer than the pixels. */
export const GLOW_SCALE = 4;

/** Reach of the bright rim and of the wide haze around it, in dithered pixels */
const RIM_RADIUS = 1;
const HAZE_RADIUS = 6;
const RIM_SHARE = 0.5;
const HAZE_SHARE = 1;

export function lightestInk(palette: RGB[]): RGB {
  if (palette.length === 0) throw new RangeError('A palette needs at least one ink');
  return palette.reduce((best, ink) =>
    relativeLuminance(ink) > relativeLuminance(best) ? ink : best,
  );
}

/** Averages each value with `radius` neighbours on both sides along one direction. Outside is dark. */
function blurLines(
  from: Float32Array,
  to: Float32Array,
  lines: number,
  length: number,
  lineStep: number,
  step: number,
  radius: number,
): void {
  const share = 1 / (2 * radius + 1);
  for (let line = 0; line < lines; line++) {
    const start = line * lineStep;
    let sum = 0;
    for (let i = 0; i < Math.min(radius, length); i++) sum += from[start + i * step]!;
    for (let i = 0; i < length; i++) {
      if (i + radius < length) sum += from[start + (i + radius) * step]!;
      if (i - radius > 0) sum -= from[start + (i - radius - 1) * step]!;
      to[start + i * step] = sum * share;
    }
  }
}

/** Two box blurs in each direction, close to a Gaussian */
function blur(source: Float32Array, width: number, height: number, radius: number): Float32Array {
  const out = Float32Array.from(source);
  const scratch = new Float32Array(source.length);
  for (let pass = 0; pass < 2; pass++) {
    blurLines(out, scratch, height, width, width, 1, radius);
    blurLines(scratch, out, width, height, 1, width, radius);
  }
  return out;
}

/**
 * The light that pixels of one ink give off: that ink everywhere, with the brightness in alpha.
 * Meant to be added on top of the picture it was made from, which stays as it is.
 */
export function glowLayer({ width, height, data }: PixelBuffer, ink: RGB): PixelBuffer {
  const lit = new Float32Array(width * height);
  for (let i = 0, p = 0; i < lit.length; i++, p += 4) {
    if (data[p] === ink.r && data[p + 1] === ink.g && data[p + 2] === ink.b) lit[i] = 1;
  }
  const rim = blur(lit, width, height, RIM_RADIUS);
  const haze = blur(lit, width, height, HAZE_RADIUS);

  const out = new Uint8ClampedArray(data.length);
  for (let i = 0, p = 0; i < lit.length; i++, p += 4) {
    out[p] = ink.r;
    out[p + 1] = ink.g;
    out[p + 2] = ink.b;
    out[p + 3] = 255 * (RIM_SHARE * rim[i]! + HAZE_SHARE * haze[i]!);
  }
  return { width, height, data: out };
}
