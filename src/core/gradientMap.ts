import { hexToRgb, oklabToRgb, rgbToOklab } from './color';
import type { PixelBuffer, RGB } from './types';

export interface GradientStop {
  id: string;
  /** Tone the color sits at: 0 = deepest shadow, 1 = brightest highlight */
  position: number;
  hex: string;
}

export const MIN_GRADIENT_STOPS = 2;
/** Within the palette limit, so stops can always be copied into it */
export const MAX_GRADIENT_STOPS = 8;

export const DEFAULT_GRADIENT_STOPS: GradientStop[] = [
  { id: 'shadow', position: 0, hex: '#161822' },
  { id: 'midtone', position: 0.5, hex: '#ff48b0' },
  { id: 'highlight', position: 1, hex: '#f7f3e8' },
];

const clamp01 = (v: number) => (v > 0 ? Math.min(1, v) : 0);

/** Stops from shadow to highlight. Stops at the same position keep their given order. */
export function sortStops(stops: GradientStop[]): GradientStop[] {
  return [...stops].sort((a, b) => a.position - b.position);
}

/** Swaps shadows and highlights. */
export function reverseStops(stops: GradientStop[]): GradientStop[] {
  return stops.map((s) => ({ ...s, position: 1 - s.position })).reverse();
}

/**
 * A gradient through the given inks, each placed at its own lightness, so tones keep their
 * brightness. Null when there are too few or too many for a gradient.
 */
export function stopsFromInks(hexes: string[]): GradientStop[] | null {
  if (hexes.length < MIN_GRADIENT_STOPS || hexes.length > MAX_GRADIENT_STOPS) return null;
  return sortStops(
    hexes.map((hex, i) => ({
      id: `ink-${i + 1}`,
      position: Math.round(clamp01(rgbToOklab(hexToRgb(hex)).L) * 100) / 100,
      hex,
    })),
  );
}

function createSampler(stops: GradientStop[]): (tone: number) => RGB {
  if (stops.length === 0) throw new RangeError('A gradient needs at least one stop');
  const sorted = sortStops(stops).map((s) => {
    const rgb = hexToRgb(s.hex);
    return { position: clamp01(s.position), rgb, lab: rgbToOklab(rgb) };
  });
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;

  return (tone) => {
    const t = clamp01(tone);
    if (t <= first.position) return first.rgb;
    if (t >= last.position) return last.rgb;
    const next = sorted.findIndex((s) => s.position > t);
    const from = sorted[next - 1]!;
    const to = sorted[next]!;
    const mix = (t - from.position) / (to.position - from.position);
    if (mix === 0) return from.rgb;
    return oklabToRgb({
      L: from.lab.L + (to.lab.L - from.lab.L) * mix,
      a: from.lab.a + (to.lab.a - from.lab.a) * mix,
      b: from.lab.b + (to.lab.b - from.lab.b) * mix,
    });
  };
}

/** The gradient's color at one tone, blended in OKLab. */
export function sampleGradient(stops: GradientStop[], tone: number): RGB {
  return createSampler(stops)(tone);
}

/**
 * 256 RGB triples, one per 8-bit gray level. Each level is placed on the gradient by its OKLab
 * lightness, the scale the stops are blended on, so black to white leaves grays unchanged.
 *
 * `turn` moves the tones along the gradient, there and back once per whole number. Running it
 * backwards on the way home avoids a hard jump from the last stop to the first.
 */
export function buildGradientLut(stops: GradientStop[], turn = 0): Uint8Array {
  const sample = createSampler(stops);
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const along = (rgbToOklab({ r: i, g: i, b: i }).L + 2 * turn) % 2;
    const { r, g, b } = sample(along > 1 ? 2 - along : along);
    lut[i * 3] = r;
    lut[i * 3 + 1] = g;
    lut[i * 3 + 2] = b;
  }
  return lut;
}

/** Recolors every pixel by its luminance. Alpha is kept. */
export function applyGradientMap(
  source: PixelBuffer,
  stops: GradientStop[],
  turn = 0,
): PixelBuffer {
  const lut = buildGradientLut(stops, turn);
  const { width, height, data } = source;
  const out = new Uint8ClampedArray(data.length);
  for (let p = 0; p < data.length; p += 4) {
    const luma = 0.2126 * data[p]! + 0.7152 * data[p + 1]! + 0.0722 * data[p + 2]!;
    const at = Math.min(255, Math.round(luma)) * 3;
    out[p] = lut[at]!;
    out[p + 1] = lut[at + 1]!;
    out[p + 2] = lut[at + 2]!;
    out[p + 3] = data[p + 3]!;
  }
  return { width, height, data: out };
}
