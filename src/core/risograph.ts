import { hexToRgb } from './color';
import { halftoneSpotThreshold } from './algorithms/halftone';
import type { PixelBuffer, RisoConfig, RisoInkLayer } from './types';

export const DEFAULT_RISO_CONFIG: RisoConfig = {
  paperHex: '#f6f1e4',
  layers: [
    {
      id: 'riso-teal',
      name: 'Teal Ink',
      hex: '#00838a',
      angle: 15,
      cellSize: 6,
      offsetX: -1,
      offsetY: 0,
      channel: 'cyan',
      gain: 1.05,
    },
    {
      id: 'riso-pink',
      name: 'Fluorescent Pink',
      hex: '#ff48b0',
      angle: 75,
      cellSize: 6,
      offsetX: 2,
      offsetY: 1,
      channel: 'magenta',
      gain: 1.05,
    },
    {
      id: 'riso-black',
      name: 'Soy Black',
      hex: '#1c1d24',
      angle: 45,
      cellSize: 7,
      offsetX: 0,
      offsetY: -1,
      channel: 'black',
      gain: 0.9,
    },
  ],
};

export function extractInkCoverage(
  r: number,
  g: number,
  b: number,
  channel: RisoInkLayer['channel'],
): number {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const k = 1 - Math.max(rn, gn, bn);
  const denom = Math.max(0.0001, 1 - k);

  switch (channel) {
    case 'cyan':
      return (1 - rn - k) / denom;
    case 'magenta':
      return (1 - gn - k) / denom;
    case 'yellow':
      return (1 - bn - k) / denom;
    case 'black':
      return k;
    case 'luminance':
      return 1 - (0.2126 * rn + 0.7152 * gn + 0.0722 * bn);
  }
}

/**
 * Single source of truth for per-pixel Risograph halftone screening shared
 * between raster preview (`runRisographSeparation`) and vector SVG plates.
 */
export function isRisoPixelInked(
  source: PixelBuffer,
  layer: RisoInkLayer,
  x: number,
  y: number,
): boolean {
  const { width, height, data } = source;
  const sx = Math.max(0, Math.min(width - 1, Math.round(x - layer.offsetX)));
  const sy = Math.max(0, Math.min(height - 1, Math.round(y - layer.offsetY)));
  const sp = (sy * width + sx) * 4;

  const coverage = Math.max(
    0,
    Math.min(
      1,
      extractInkCoverage(data[sp]!, data[sp + 1]!, data[sp + 2]!, layer.channel) *
        layer.gain,
    ),
  );

  const threshold = halftoneSpotThreshold(
    x,
    y,
    Math.max(2, layer.cellSize),
    layer.angle,
  );

  return coverage > threshold;
}

/**
 * Separates an RGB image into spot-color Risograph ink plates, screens each
 * plate at its own angle + misprint offset, and composites with subtractive
 * multiply ink blending on top of paper stock.
 */
export function runRisographSeparation(
  source: PixelBuffer,
  config: RisoConfig,
): { buffer: PixelBuffer; durationMs: number } {
  const t0 = performance.now();
  const { width, height } = source;
  const paper = hexToRgb(config.paperHex);
  const inkRgbs = config.layers.map((l) => hexToRgb(l.hex));
  const out = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let accR = paper.r / 255;
      let accG = paper.g / 255;
      let accB = paper.b / 255;

      for (let li = 0; li < config.layers.length; li++) {
        const layer = config.layers[li]!;
        if (isRisoPixelInked(source, layer, x, y)) {
          const ink = inkRgbs[li]!;
          // Subtractive overprint blend (Risograph inks are semi-translucent)
          accR *= 0.12 + 0.88 * (ink.r / 255);
          accG *= 0.12 + 0.88 * (ink.g / 255);
          accB *= 0.12 + 0.88 * (ink.b / 255);
        }
      }

      const dst = (y * width + x) * 4;
      out[dst] = Math.round(Math.max(0, Math.min(1, accR)) * 255);
      out[dst + 1] = Math.round(Math.max(0, Math.min(1, accG)) * 255);
      out[dst + 2] = Math.round(Math.max(0, Math.min(1, accB)) * 255);
      out[dst + 3] = 255;
    }
  }

  return {
    buffer: { width, height, data: out },
    durationMs: performance.now() - t0,
  };
}
