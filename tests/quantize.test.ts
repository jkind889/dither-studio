import { describe, expect, it } from 'vitest';
import { hexToRgb, relativeLuminance } from '../src/core/color';
import { extractOklabPalette } from '../src/core/quantize';
import { DEFAULT_RISO_CONFIG, isRisoPixelInked } from '../src/core/risograph';
import { exportRisographPlatesToSvg } from '../src/core/risographExport';
import { generateSample } from '../src/core/samples';
import type { PixelBuffer } from '../src/core/types';

const HEX_RE = /^#[0-9a-f]{6}$/;

function makeSolidBuffer(width: number, height: number, hex: string): PixelBuffer {
  const rgb = hexToRgb(hex);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    data[p] = rgb.r;
    data[p + 1] = rgb.g;
    data[p + 2] = rgb.b;
    data[p + 3] = 255;
  }
  return { width, height, data };
}

function makeStripedBuffer(
  width: number,
  height: number,
  hexColors: string[],
): PixelBuffer {
  const rgbs = hexColors.map(hexToRgb);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const band = Math.min(
        rgbs.length - 1,
        Math.floor((x * rgbs.length) / width),
      );
      const rgb = rgbs[band]!;
      const p = (y * width + x) * 4;
      data[p] = rgb.r;
      data[p + 1] = rgb.g;
      data[p + 2] = rgb.b;
      data[p + 3] = 255;
    }
  }
  return { width, height, data };
}

function maxChannelDelta(hexA: string, hexB: string): number {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return Math.max(
    Math.abs(a.r - b.r),
    Math.abs(a.g - b.g),
    Math.abs(a.b - b.b),
  );
}

describe('OKLab auto-palette extraction (k-means++)', () => {
  it('recovers 3 distinct colors accurately from a synthetic 3-color image', () => {
    const expected = ['#0c2766', '#e87a6b', '#f4f2eb'];
    const buf = makeStripedBuffer(90, 40, expected);
    const extracted = extractOklabPalette(buf, 3);

    expect(extracted).toHaveLength(3);
    for (const hex of extracted) {
      expect(hex).toMatch(HEX_RE);
    }

    const expectedSorted = [...expected].sort(
      (a, b) => relativeLuminance(hexToRgb(a)) - relativeLuminance(hexToRgb(b)),
    );
    for (let i = 0; i < 3; i++) {
      expect(maxChannelDelta(extracted[i]!, expectedSorted[i]!)).toBeLessThanOrEqual(2);
    }
  });

  it('is completely NaN-safe on solid single-color, low-color, and 1x1 buffers', () => {
    const solid = makeSolidBuffer(32, 32, '#4287f5');
    const solidPalette = extractOklabPalette(solid, 5);
    expect(solidPalette).toHaveLength(5);
    for (const hex of solidPalette) {
      expect(hex).toMatch(HEX_RE);
      expect(hex).not.toContain('NaN');
      expect(maxChannelDelta(hex, '#4287f5')).toBeLessThanOrEqual(1);
    }

    const tiny = makeSolidBuffer(1, 1, '#ff48b0');
    const tinyPalette = extractOklabPalette(tiny, 4);
    expect(tinyPalette).toHaveLength(4);
    for (const hex of tinyPalette) {
      expect(hex).toMatch(HEX_RE);
      expect(maxChannelDelta(hex, '#ff48b0')).toBeLessThanOrEqual(1);
    }

    const twoTone = makeStripedBuffer(40, 20, ['#141414', '#f7f3e8']);
    const overRequested = extractOklabPalette(twoTone, 6);
    expect(overRequested).toHaveLength(6);
    for (const hex of overRequested) {
      expect(hex).toMatch(HEX_RE);
      const nearDark = maxChannelDelta(hex, '#141414') <= 2;
      const nearLight = maxChannelDelta(hex, '#f7f3e8') <= 2;
      expect(nearDark || nearLight).toBe(true);
    }
  });

  it('clamps colorCount into [2, 16] and is deterministic across calls', () => {
    const sample = generateSample('rotunda-glow', 64, 48);

    expect(extractOklabPalette(sample, 0)).toHaveLength(2);
    expect(extractOklabPalette(sample, 1)).toHaveLength(2);
    expect(extractOklabPalette(sample, -5)).toHaveLength(2);
    expect(extractOklabPalette(sample, 4)).toHaveLength(4);
    expect(extractOklabPalette(sample, 8)).toHaveLength(8);
    expect(extractOklabPalette(sample, 16)).toHaveLength(16);
    expect(extractOklabPalette(sample, 99)).toHaveLength(16);
    expect(extractOklabPalette(sample, Number.POSITIVE_INFINITY)).toHaveLength(16);
    expect(extractOklabPalette(sample, Number.NaN)).toHaveLength(2);

    const runA = extractOklabPalette(sample, 5, 512);
    const runB = extractOklabPalette(sample, 5, 512);
    expect(runA).toEqual(runB);
  });

  it('ignores mostly-transparent pixels during extraction', () => {
    const w = 40;
    const h = 20;
    const data = new Uint8ClampedArray(w * h * 4);
    // 75% transparent black background + red & blue opaque patches
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        if (x < 5) {
          data[p] = 220;
          data[p + 1] = 20;
          data[p + 2] = 20;
          data[p + 3] = 255;
        } else if (x < 10) {
          data[p] = 20;
          data[p + 1] = 60;
          data[p + 2] = 220;
          data[p + 3] = 255;
        } else {
          data[p + 3] = 0;
        }
      }
    }
    const palette = extractOklabPalette({ width: w, height: h, data }, 2);
    expect(palette).toHaveLength(2);
    // Neither extracted color should collapse to #000000
    expect(palette.some((hex) => maxChannelDelta(hex, '#dc1414') <= 4)).toBe(true);
    expect(palette.some((hex) => maxChannelDelta(hex, '#143cdc') <= 4)).toBe(true);
  });

  it('sorts extracted colors dark -> light by relativeLuminance', () => {
    const sample = generateSample('editorial-grid', 80, 60);
    const palette = extractOklabPalette(sample, 6);

    expect(palette).toHaveLength(6);
    for (let i = 0; i < palette.length; i++) {
      expect(palette[i]).toMatch(HEX_RE);
      if (i > 0) {
        const prevLum = relativeLuminance(hexToRgb(palette[i - 1]!));
        const currLum = relativeLuminance(hexToRgb(palette[i]!));
        expect(prevLum).toBeLessThanOrEqual(currLum + 1e-12);
      }
    }
  });
});

describe('Risograph per-ink SVG plate exporter', () => {
  it('generates valid per-ink halftone plates and multiply-blended combined SVG with marks', () => {
    const sample = generateSample('rotunda-glow', 48, 36);
    const result = exportRisographPlatesToSvg(sample, DEFAULT_RISO_CONFIG);

    expect(result.plates).toHaveLength(DEFAULT_RISO_CONFIG.layers.length);

    // Combined proof SVG checks
    const { combinedSvg } = result;
    expect(combinedSvg.startsWith('<svg ')).toBe(true);
    expect(combinedSvg.endsWith('</svg>')).toBe(true);
    expect(combinedSvg).not.toContain('NaN');
    expect(combinedSvg).toContain(`fill="${DEFAULT_RISO_CONFIG.paperHex}"`);
    expect(combinedSvg).toContain('mix-blend-mode: multiply');
    expect(combinedSvg).toContain('class="crop-marks"');
    expect(combinedSvg).toContain('class="registration-marks"');
    expect(combinedSvg).toContain('<circle ');
    expect(combinedSvg).toContain('<line ');

    const openG = (combinedSvg.match(/<g\b/g) ?? []).length;
    const closeG = (combinedSvg.match(/<\/g>/g) ?? []).length;
    expect(openG).toBe(closeG);

    // Individual plate SVG checks
    for (let i = 0; i < DEFAULT_RISO_CONFIG.layers.length; i++) {
      const layer = DEFAULT_RISO_CONFIG.layers[i]!;
      const plate = result.plates[i]!;
      expect(plate.id).toBe(layer.id);
      expect(plate.name).toBe(layer.name);
      expect(plate.hex).toBe(layer.hex);

      expect(plate.svg.startsWith('<svg ')).toBe(true);
      expect(plate.svg.endsWith('</svg>')).toBe(true);
      expect(plate.svg).not.toContain('NaN');
      expect(plate.svg).toContain(`fill="${layer.hex}"`);
      expect(plate.svg).toContain(`data-angle="${layer.angle}"`);
      expect(plate.svg).toContain(`data-cell-size="${layer.cellSize}"`);
      expect(plate.svg).toContain(`data-channel="${layer.channel}"`);
      expect(plate.svg).toContain('class="crop-marks"');
      expect(plate.svg).toContain('class="registration-marks"');
      expect(plate.svg).toContain('<path fill=');

      const pOpenG = (plate.svg.match(/<g\b/g) ?? []).length;
      const pCloseG = (plate.svg.match(/<\/g>/g) ?? []).length;
      expect(pOpenG).toBe(pCloseG);
    }
  });

  it('respects scale and disables marks cleanly when configured off', () => {
    const sample = makeSolidBuffer(24, 16, '#00ffff'); // pure cyan
    const result = exportRisographPlatesToSvg(sample, DEFAULT_RISO_CONFIG, {
      scale: 2,
      includeCropMarks: false,
      includeRegistrationMarks: false,
    });

    expect(result.combinedSvg).toContain('viewBox="0 0 48 32"');
    expect(result.combinedSvg).not.toContain('crop-marks');
    expect(result.combinedSvg).not.toContain('registration-marks');

    const cyanPlate = result.plates.find((p) => p.id === 'riso-teal')!;
    const magentaPlate = result.plates.find((p) => p.id === 'riso-pink')!;
    const blackPlate = result.plates.find((p) => p.id === 'riso-black')!;

    expect(cyanPlate.svg).toContain('viewBox="0 0 48 32"');
    expect(cyanPlate.svg).toContain('<path fill="#00838a"');
    expect(magentaPlate.svg).not.toContain('<path ');
    expect(blackPlate.svg).not.toContain('<path ');
  });

  it('matches per-pixel raster screening and escapes special XML characters', () => {
    const sample = generateSample('sphere-wedge', 24, 18);
    const config = {
      paperHex: '#f6f1e4',
      layers: [
        {
          id: 'plate "A" & <1>',
          name: 'Ink <A> & "B"',
          hex: '#00838a',
          angle: 22,
          cellSize: 5,
          offsetX: 2,
          offsetY: -1,
          channel: 'cyan' as const,
          gain: 1.1,
        },
      ],
    };
    const result = exportRisographPlatesToSvg(sample, config, {
      scale: 1,
      includeCropMarks: false,
      includeRegistrationMarks: false,
    });
    const plateSvg = result.plates[0]!.svg;
    expect(plateSvg).toContain('Ink &lt;A&gt; &amp; &quot;B&quot;');
    expect(plateSvg).toContain('data-plate-id="plate &quot;A&quot; &amp; &lt;1&gt;"');

    // Reconstruct raster mask from SVG path runs and compare pixel-for-pixel with isRisoPixelInked
    const dMatch = plateSvg.match(/<path[^>]*\sd="([^"]*)"/);
    expect(dMatch).not.toBeNull();
    const svgMask = new Uint8Array(sample.width * sample.height);
    if (dMatch) {
      for (const m of dMatch[1]!.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+Z/g)) {
        const rx = Number(m[1]);
        const ry = Number(m[2]);
        const rw = Number(m[3]);
        for (let x = rx; x < rx + rw; x++) {
          svgMask[ry * sample.width + x] = 1;
        }
      }
    }
    const layer = config.layers[0]!;
    for (let y = 0; y < sample.height; y++) {
      for (let x = 0; x < sample.width; x++) {
        const expected = isRisoPixelInked(sample, layer, x, y) ? 1 : 0;
        expect(svgMask[y * sample.width + x]).toBe(expected);
      }
    }
  });
});
