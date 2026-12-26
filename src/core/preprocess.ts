import type { PixelBuffer, PreprocessOptions } from './types';

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Downscales by integer pixelScale using area averaging, then applies
 * brightness, contrast, gamma, and optional perceptual grayscale.
 */
export function preprocessBuffer(
  source: PixelBuffer,
  options: PreprocessOptions,
): PixelBuffer {
  const scale = Math.max(1, Math.floor(options.pixelScale));
  const outW = Math.max(1, Math.floor(source.width / scale));
  const outH = Math.max(1, Math.floor(source.height / scale));
  const out = new Uint8ClampedArray(outW * outH * 4);

  const contrastFactor =
    (259 * (options.contrast + 255)) / (255 * (259 - options.contrast));
  const invGamma = 1 / Math.max(0.1, options.gamma);
  /** Brightness + contrast, then gamma */
  const adjust = (v: number): number => {
    const lit = contrastFactor * (v + options.brightness - 128) + 128;
    return Math.pow(Math.max(0, Math.min(255, lit)) / 255, invGamma) * 255;
  };

  // Without averaging, channels are whole bytes, so each of the 256 is only computed once.
  if (scale === 1) {
    const lut = Float64Array.from({ length: 256 }, (_, v) => adjust(v));
    const { data } = source;
    for (let p = 0; p < out.length; p += 4) {
      let r = lut[data[p]!]!;
      let g = lut[data[p + 1]!]!;
      let b = lut[data[p + 2]!]!;
      if (options.grayscale) r = g = b = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      out[p] = clampByte(r);
      out[p + 1] = clampByte(g);
      out[p + 2] = clampByte(b);
      out[p + 3] = data[p + 3]!;
    }
    return { width: outW, height: outH, data: out };
  }

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let count = 0;

      const sy0 = y * scale;
      const sx0 = x * scale;
      for (let dy = 0; dy < scale && sy0 + dy < source.height; dy++) {
        const row = (sy0 + dy) * source.width;
        for (let dx = 0; dx < scale && sx0 + dx < source.width; dx++) {
          const idx = (row + sx0 + dx) * 4;
          rSum += source.data[idx]!;
          gSum += source.data[idx + 1]!;
          bSum += source.data[idx + 2]!;
          aSum += source.data[idx + 3]!;
          count++;
        }
      }

      let r = adjust(rSum / count);
      let g = adjust(gSum / count);
      let b = adjust(bSum / count);
      const a = aSum / count;

      if (options.grayscale) {
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = lum;
        g = lum;
        b = lum;
      }

      const dst = (y * outW + x) * 4;
      out[dst] = clampByte(r);
      out[dst + 1] = clampByte(g);
      out[dst + 2] = clampByte(b);
      out[dst + 3] = clampByte(a);
    }
  }

  return { width: outW, height: outH, data: out };
}
