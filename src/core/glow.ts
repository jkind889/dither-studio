import { relativeLuminance } from './color';
import type { PixelBuffer, RGB } from './types';

/** Glowing pictures are drawn this many times larger, so the light can be softer than the pixels. */
export const GLOW_SCALE = 4;
/** Glow makes thousands of in-between colors. More of them doubles a GIF for no visible gain. */
export const GLOW_GIF_COLORS = 64;
/** Longest side of a glowing still. Large pictures are enlarged less to stay within it. */
const MAX_GLOW_SIDE = 1920;

/** How many times larger to draw a glowing still */
export function stillGlowScale(width: number, height: number, maxSide = MAX_GLOW_SIDE): number {
  return Math.max(1, Math.min(GLOW_SCALE, Math.floor(maxSide / Math.max(width, height))));
}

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

/** The bright rim and the wide haze together */
function spread(source: Float32Array, width: number, height: number): Float32Array {
  const out = blur(source, width, height, RIM_RADIUS);
  const haze = blur(source, width, height, HAZE_RADIUS);
  for (let i = 0; i < out.length; i++) out[i] = RIM_SHARE * out[i]! + HAZE_SHARE * haze[i]!;
  return out;
}

/**
 * The light that pixels of one ink give off, with its brightness in alpha. Meant to be added on
 * top of the picture, which stays as it is.
 *
 * `finished` is the same picture after layers and transparency. The light takes its colors, so a
 * tinted ink gives tinted light, and one that was removed gives none.
 */
export function glowLayer(
  dithered: PixelBuffer,
  ink: RGB,
  finished: PixelBuffer = dithered,
): PixelBuffer {
  const { width, height, data } = dithered;
  const lit = new Float32Array(width * height);
  let isTinted = false;
  for (let i = 0, p = 0; i < lit.length; i++, p += 4) {
    if (data[p] !== ink.r || data[p + 1] !== ink.g || data[p + 2] !== ink.b) continue;
    lit[i] = finished.data[p + 3]! / 255;
    isTinted ||=
      finished.data[p] !== ink.r ||
      finished.data[p + 1] !== ink.g ||
      finished.data[p + 2] !== ink.b;
  }

  const light = spread(lit, width, height);
  const out = new Uint8ClampedArray(data.length);
  [ink.r, ink.g, ink.b].forEach((value, channel) => {
    const colored = isTinted
      ? spread(lit.map((l, i) => l * finished.data[i * 4 + channel]!), width, height)
      : null;
    for (let i = 0; i < light.length; i++) {
      out[i * 4 + channel] = !colored ? value : light[i]! > 0 ? colored[i]! / light[i]! : 0;
    }
  });
  for (let i = 0; i < light.length; i++) out[i * 4 + 3] = 255 * light[i]!;
  return { width, height, data: out };
}
