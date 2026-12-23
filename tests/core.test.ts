import { describe, expect, it } from 'vitest';
import { ALGORITHMS, runDither } from '../src/core/algorithms';
import { generateBayerMatrix } from '../src/core/algorithms/bayer';
import { generateBlueNoiseTile } from '../src/core/algorithms/blueNoise';
import { hexToRgb, oklabToRgb, rgbToHex, rgbToOklab } from '../src/core/color';
import { exportDitherToSvg } from '../src/core/exporters';
import { preprocessBuffer } from '../src/core/preprocess';
import { DEFAULT_RISO_CONFIG, runRisographSeparation } from '../src/core/risograph';
import { generateSample } from '../src/core/samples';

describe('OKLab color conversions', () => {
  it('round-trips representative sRGB colors within 1 channel unit', () => {
    const samples = ['#000000', '#ffffff', '#ff48b0', '#00838a', '#0c2766', '#e87a6b'];
    for (const hex of samples) {
      const rgb = hexToRgb(hex);
      const back = oklabToRgb(rgbToOklab(rgb));
      expect(Math.abs(back.r - rgb.r)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.g - rgb.g)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.b - rgb.b)).toBeLessThanOrEqual(1);
      expect(rgbToHex(rgb)).toBe(hex);
    }
  });
});

describe('Ordered matrices & blue noise', () => {
  it('generates balanced zero-mean Bayer matrices', () => {
    for (const size of [2, 4, 8] as const) {
      const m = generateBayerMatrix(size);
      expect(m.length).toBe(size * size);
      const mean = m.reduce((acc, v) => acc + v, 0) / m.length;
      expect(Math.abs(mean)).toBeLessThan(1e-6);
    }
  });

  it('generates deterministic, zero-mean blue noise tiles', () => {
    const a = generateBlueNoiseTile(16);
    const b = generateBlueNoiseTile(16);
    expect(a.length).toBe(256);
    expect(Array.from(a)).toEqual(Array.from(b));
    const mean = a.reduce((acc, v) => acc + v, 0) / a.length;
    expect(Math.abs(mean)).toBeLessThan(1e-6);
  });
});

describe('Dithering engines & SVG exporter', () => {
  const palette = [hexToRgb('#0f0f10'), hexToRgb('#f4f2eb')];
  const sample = generateSample('sphere-wedge', 64, 48);

  it('runs every registered algorithm and outputs only palette colors', () => {
    const allowed = new Set(palette.map((c) => `${c.r},${c.g},${c.b}`));

    for (const meta of ALGORITHMS) {
      const result = runDither(sample, {
        algorithm: meta.id,
        palette,
        serpentine: true,
        strength: 1,
        halftoneCellSize: 5,
        halftoneAngle: 30,
        useOklab: true,
      });

      expect(result.buffer.width).toBe(64);
      expect(result.buffer.height).toBe(48);
      expect(result.indices.length).toBe(64 * 48);

      for (let i = 0; i < result.buffer.data.length; i += 4) {
        const key = `${result.buffer.data[i]},${result.buffer.data[i + 1]},${result.buffer.data[i + 2]}`;
        expect(allowed.has(key)).toBe(true);
      }
    }
  });

  it('produces valid run-length merged vector SVG', () => {
    const res = runDither(sample, {
      algorithm: 'atkinson',
      palette,
      serpentine: true,
      strength: 1,
      halftoneCellSize: 6,
      halftoneAngle: 30,
      useOklab: true,
    });
    const svg = exportDitherToSvg(res, 2);
    expect(svg.startsWith('<svg ')).toBe(true);
    expect(svg).toContain('viewBox="0 0 128 96"');
    expect(svg).toContain('<path fill=');
    expect(svg.endsWith('</svg>')).toBe(true);
  });
});

describe('Preprocessing & Risograph separation', () => {
  it('downscales cleanly by pixelScale', () => {
    const src = generateSample('editorial-grid', 64, 48);
    const pre = preprocessBuffer(src, {
      pixelScale: 2,
      brightness: 0,
      contrast: 0,
      gamma: 1,
      grayscale: true,
    });
    expect(pre.width).toBe(32);
    expect(pre.height).toBe(24);
    // Grayscale invariant: R == G == B
    expect(pre.data[0]).toBe(pre.data[1]);
    expect(pre.data[1]).toBe(pre.data[2]);
  });

  it('composites multi-ink Risograph plates onto paper stock', () => {
    const src = generateSample('rotunda-glow', 48, 36);
    const riso = runRisographSeparation(src, DEFAULT_RISO_CONFIG);
    expect(riso.buffer.width).toBe(48);
    expect(riso.buffer.height).toBe(36);
    expect(riso.buffer.data.length).toBe(48 * 36 * 4);
  });
});
