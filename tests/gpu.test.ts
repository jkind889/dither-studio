import { describe, expect, it } from 'vitest';
import { ALGORITHMS, runDither } from '../src/core/algorithms';
import { generateBayerMatrix } from '../src/core/algorithms/bayer';
import { generateBlueNoiseTile } from '../src/core/algorithms/blueNoise';
import { halftoneSpotThreshold } from '../src/core/algorithms/halftone';
import { BUILTIN_PALETTES, hexToRgb, relativeLuminance, rgbToOklab } from '../src/core/color';
import {
  DITHER_FRAGMENT_SHADER,
  DITHER_UNIFORMS,
  encodeThresholdFloatData,
  FULLSCREEN_VERTEX_SHADER,
  isWebGL2Supported,
  packPaletteUniforms,
  packRisoUniforms,
  referenceDitherPixel,
  referenceInkCoverage,
  referenceOklab,
  referenceRisoPixel,
  referenceSampleSource,
  referenceSpotThreshold,
  RISO_CHANNEL_MAP,
  RISOGRAPH_FRAGMENT_SHADER,
  RISOGRAPH_UNIFORMS,
  supportsGpuAlgorithm,
  WebGLDitherPipeline,
  type GpuAlgorithmId,
} from '../src/core/gpu';
import { preprocessBuffer } from '../src/core/preprocess';
import {
  DEFAULT_RISO_CONFIG,
  extractInkCoverage,
  runRisographSeparation,
} from '../src/core/risograph';
import type {
  AlgorithmId,
  DitherOptions,
  PixelBuffer,
  PreprocessOptions,
  RisoConfig,
  RisoInkLayer,
} from '../src/core/types';

const GPU_SUPPORT: Record<AlgorithmId, boolean> = {
  'bayer-2': true,
  'bayer-4': true,
  'bayer-8': true,
  'blue-noise': true,
  halftone: true,
  pattern: false,
  atkinson: false,
  'floyd-steinberg': false,
  stucki: false,
  'jarvis-judice-ninke': false,
  riemersma: false,
  'voronoi-stipple': false,
};
const GPU_ALGORITHMS: GpuAlgorithmId[] = [
  'bayer-2',
  'bayer-4',
  'bayer-8',
  'blue-noise',
  'halftone',
];
const CHANNELS: RisoInkLayer['channel'][] = ['cyan', 'magenta', 'yellow', 'black', 'luminance'];

/** Deterministic gradient + noise with varying alpha. */
function testImage(width: number, height: number): PixelBuffer {
  let seed = 12345;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const x = i % width;
    const y = Math.floor(i / width);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i * 4] = (x / width) * 255 + (seed >>> 27);
    data[i * 4 + 1] = (y / height) * 255 - ((seed >>> 22) & 31);
    data[i * 4 + 2] = 255 - ((x + y) / (width + height)) * 255;
    data[i * 4 + 3] = 255 - ((x * 7) % 256);
  }
  return { width, height, data };
}

function mismatchedPixels(a: PixelBuffer, b: PixelBuffer): number {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let count = 0;
  for (let p = 0; p < a.data.length; p += 4) {
    if ([0, 1, 2, 3].some((ch) => a.data[p + ch] !== b.data[p + ch])) count++;
  }
  return count;
}

function renderReference(
  width: number,
  height: number,
  pixel: (x: number, y: number) => number[],
): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  }
  return { width, height, data };
}

const palettes = BUILTIN_PALETTES.map((p) => p.colors.map(hexToRgb));
const baseOptions: Omit<DitherOptions, 'algorithm' | 'palette'> = {
  serpentine: true,
  strength: 1,
  halftoneCellSize: 6,
  halftoneAngle: 45,
  useOklab: true,
};

const TONES: PreprocessOptions[] = [
  { pixelScale: 1, brightness: 0, contrast: 0, gamma: 1, grayscale: false },
  { pixelScale: 2, brightness: 0, contrast: 0, gamma: 1, grayscale: false },
  { pixelScale: 3, brightness: 18, contrast: 35, gamma: 1.4, grayscale: false },
  { pixelScale: 6, brightness: -40, contrast: -60, gamma: 0.5, grayscale: true },
  { pixelScale: 100, brightness: 5, contrast: 10, gamma: 1, grayscale: false },
];

describe('GPU capability checks', () => {
  it('classifies every AlgorithmId', () => {
    expect(ALGORITHMS.map((a) => a.id).sort()).toEqual(Object.keys(GPU_SUPPORT).sort());
    for (const { id } of ALGORITHMS) {
      expect(supportsGpuAlgorithm(id), id).toBe(GPU_SUPPORT[id]);
    }
  });

  it('reports no WebGL 2 in Node', () => {
    expect(isWebGL2Supported()).toBe(false);
  });

  it('throws a clean error when the canvas has no WebGL 2 context', () => {
    const canvas = { getContext: () => null } as unknown as HTMLCanvasElement;
    expect(() => new WebGLDitherPipeline(canvas)).toThrow(/WebGL 2 is not available/);
  });
});

describe('shader sources', () => {
  it('starts every shader with the GLSL ES 3.00 directive', () => {
    for (const src of [
      FULLSCREEN_VERTEX_SHADER,
      DITHER_FRAGMENT_SHADER,
      RISOGRAPH_FRAGMENT_SHADER,
    ]) {
      expect(src.startsWith('#version 300 es\n')).toBe(true);
      expect(src.match(/#version/g)).toHaveLength(1);
      expect(src).not.toMatch(/undefined|NaN|\[object/);
    }
  });

  it('declares exactly the uniforms the pipeline looks up', () => {
    const declared = (src: string) =>
      [...src.matchAll(/^uniform \w+ (\w+)/gm)].map((m) => m[1]!).sort();
    expect(declared(DITHER_FRAGMENT_SHADER)).toEqual([...DITHER_UNIFORMS].sort());
    expect(declared(RISOGRAPH_FRAGMENT_SHADER)).toEqual([...RISOGRAPH_UNIFORMS].sort());
  });
});

describe('packPaletteUniforms', () => {
  const palette = ['#f7f3e8', '#161822', '#ff48b0', '#00838a'].map(hexToRgb);

  it('keeps order and precomputes OKLab for ordered modes', () => {
    const packed = packPaletteUniforms(palette);
    expect(packed.count).toBe(4);
    palette.forEach((c, i) => {
      const lab = rgbToOklab(c);
      expect([...packed.rgb.slice(i * 3, i * 3 + 3)]).toEqual([c.r, c.g, c.b]);
      expect([...packed.lab.slice(i * 3, i * 3 + 3)]).toEqual(
        [lab.L, lab.a, lab.b].map(Math.fround),
      );
    });
  });

  it('sorts dark to light for halftone, stably, with matching OKLab', () => {
    const withTie = [...palette, { ...palette[1]! }];
    const packed = packPaletteUniforms(withTie, true);
    const expected = withTie
      .map((c, i) => ({ i, lum: relativeLuminance(c) }))
      .sort((a, b) => a.lum - b.lum)
      .map((e) => e.i);
    expect([...packed.order.slice(0, 5)]).toEqual(expected);
    expected.forEach((source, slot) => {
      expect(packed.rgb[slot * 3]).toBe(withTie[source]!.r);
      expect(packed.lab[slot * 3]).toBe(Math.fround(rgbToOklab(withTie[source]!).L));
    });
  });

  it('clamps to 1..16 colors', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ r: i, g: i, b: i }));
    expect(packPaletteUniforms(many).count).toBe(16);
    expect(packPaletteUniforms([]).count).toBe(1);
    expect(packPaletteUniforms([]).rgb).toHaveLength(48);
  });

  it('refills a reused target whenever palette content or sorting changes', () => {
    const target = packPaletteUniforms(palette);
    expect(packPaletteUniforms(palette, true, target)).toBe(target);
    expect(target).toEqual(packPaletteUniforms(palette, true));
    const edited = palette.map((c) => ({ ...c }));
    edited[1]!.g = 200;
    expect(packPaletteUniforms(edited, true, target)).toEqual(packPaletteUniforms(edited, true));
    expect(packPaletteUniforms(edited.slice(0, 2), false, target)).toEqual(
      packPaletteUniforms(edited.slice(0, 2)),
    );
  });
});

describe('packRisoUniforms', () => {
  const layer = DEFAULT_RISO_CONFIG.layers[0]!;

  it('packs paper, ink, screen, offset and channel codes', () => {
    expect(RISO_CHANNEL_MAP).toEqual({ cyan: 0, magenta: 1, yellow: 2, black: 3, luminance: 4 });
    const layers = CHANNELS.map((channel, i) => ({
      ...layer,
      channel,
      angle: i * 20,
      cellSize: i,
      offsetX: i + 0.5,
      offsetY: 1 - i,
      gain: 0.5 + i,
    }));
    const u = packRisoUniforms({ paperHex: '#f6f1e4', layers });
    expect([...u.paperRgb]).toEqual([0xf6, 0xf1, 0xe4].map((v) => Math.fround(v / 255)));
    expect(u.layerCount).toBe(5);
    expect([...u.channel.slice(0, 5)]).toEqual([0, 1, 2, 3, 4]);
    layers.forEach((l, i) => {
      const rad = (l.angle * Math.PI) / 180;
      expect([...u.screen.slice(i * 4, i * 4 + 4)]).toEqual(
        [Math.max(2, l.cellSize), Math.cos(rad), Math.sin(rad), l.gain].map(Math.fround),
      );
      expect(u.offset[i * 2]).toBe(l.offsetX);
      expect(u.offset[i * 2 + 1]).toBe(l.offsetY);
      expect(u.inkRgb[i * 3 + 1]).toBe(Math.fround(0x83 / 255));
    });
  });

  it('clamps to 8 layers and accepts none', () => {
    const layers = Array.from({ length: 11 }, () => layer);
    expect(packRisoUniforms({ paperHex: '#fff', layers }).layerCount).toBe(8);
    expect(packRisoUniforms({ paperHex: '#fff', layers: [] }).layerCount).toBe(0);
  });

  it('refreshes colors when a target is reused', () => {
    const target = packRisoUniforms(DEFAULT_RISO_CONFIG);
    const next = { paperHex: '#102030', layers: [{ ...layer, hex: '#405060' }] };
    expect(packRisoUniforms(next, target)).toBe(target);
    const fresh = packRisoUniforms(next);
    expect(target.paperRgb).toEqual(fresh.paperRgb);
    expect(target.inkRgb.slice(0, 3)).toEqual(fresh.inkRgb.slice(0, 3));
    expect(target.layerCount).toBe(1);
  });
});

describe('encodeThresholdFloatData', () => {
  it('matches the CPU threshold tiles exactly', () => {
    for (const size of [2, 4, 8] as const) {
      const tile = encodeThresholdFloatData(`bayer-${size}`);
      expect(tile).toEqual({ size, data: generateBayerMatrix(size) });
    }
    expect(encodeThresholdFloatData('blue-noise')).toEqual({
      size: 32,
      data: generateBlueNoiseTile(32),
    });
  });
});

describe('shader formula parity with the CPU core', () => {
  it('matches rgbToOklab across the RGB cube', () => {
    let worst = 0;
    for (let r = 0; r <= 255; r += 15) {
      for (let g = 0; g <= 255; g += 15) {
        for (let b = 0; b <= 255; b += 15) {
          const lab = rgbToOklab({ r, g, b });
          const [L, A, B] = referenceOklab(r, g, b);
          worst = Math.max(
            worst,
            Math.abs(L - lab.L),
            Math.abs(A - lab.a),
            Math.abs(B - lab.b),
          );
        }
      }
    }
    expect(worst).toBeLessThan(1e-9);
  });

  it('matches halftoneSpotThreshold at every angle and cell size', () => {
    let worst = 0; // Bounded by the shader's 1e-4 snap to 1 at cell corners
    for (const cell of [2, 3.5, 6, 18]) {
      for (const angle of [0, 15, 45, 75, 90, -30]) {
        const rad = (angle * Math.PI) / 180;
        for (let y = 0; y < 40; y++) {
          for (let x = 0; x < 40; x++) {
            const ref = referenceSpotThreshold(x, y, cell, Math.cos(rad), Math.sin(rad));
            worst = Math.max(worst, Math.abs(ref - halftoneSpotThreshold(x, y, cell, angle)));
          }
        }
      }
    }
    expect(worst).toBeLessThanOrEqual(1e-4);
  });

  it('matches extractInkCoverage for every channel', () => {
    const colors = ['#000000', '#ffffff', '#808080', '#c8285a', '#00ff03'].map(hexToRgb);
    for (const channel of CHANNELS) {
      for (const { r, g, b } of colors) {
        expect(referenceInkCoverage(r, g, b, RISO_CHANNEL_MAP[channel])).toBeCloseTo(
          extractInkCoverage(r, g, b, channel),
          12,
        );
      }
    }
  });

  it('gives grays no color ink and solids full ink, with no float residue', () => {
    const { cyan, magenta, yellow, black, luminance } = RISO_CHANNEL_MAP;
    for (let v = 0; v <= 255; v++) {
      for (const channel of [cyan, magenta, yellow]) {
        expect(referenceInkCoverage(v, v, v, channel)).toBe(0);
      }
    }
    for (const channel of [black, luminance]) {
      expect(referenceInkCoverage(255, 255, 255, channel)).toBe(0);
      expect(referenceInkCoverage(0, 0, 0, channel)).toBeCloseTo(1, 12);
      expect(referenceInkCoverage(0, 0, 0, channel)).toBeLessThanOrEqual(1);
    }
    expect(referenceSpotThreshold(0, 0, 6, 1, 0)).toBe(1);
    expect(referenceSpotThreshold(3, 3, 6, 1, 0)).toBe(0);
  });

  it('matches preprocessBuffer, including dropped edges and oversized scales', () => {
    const source = testImage(47, 35);
    for (const tone of TONES) {
      const cpu = preprocessBuffer(source, tone);
      const ref = renderReference(cpu.width, cpu.height, (x, y) =>
        referenceSampleSource(source, x, y, cpu.width, cpu.height, tone),
      );
      expect(mismatchedPixels(ref, cpu), JSON.stringify(tone)).toBe(0);
    }
  });

  it('area-averages when the output size is unrelated to the source size', () => {
    const source: PixelBuffer = {
      width: 4,
      height: 1,
      data: new Uint8ClampedArray([0, 100, 200, 255].flatMap((v) => [v, v, v, 255])),
    };
    expect(referenceSampleSource(source, 0, 0, 2, 1)[0]).toBe(50);
    expect(referenceSampleSource(source, 1, 0, 2, 1)[0]).toBe(228);
    expect(referenceSampleSource(source, 7, 0, 8, 1)[0]).toBe(255);
  });

  it('matches runDither for every GPU algorithm, palette and color metric', () => {
    const source = testImage(48, 40);
    for (const algorithm of GPU_ALGORITHMS) {
      const tile = algorithm === 'halftone' ? null : encodeThresholdFloatData(algorithm);
      for (const palette of palettes) {
        const packed = packPaletteUniforms(palette, algorithm === 'halftone');
        for (const useOklab of [true, false]) {
          for (const strength of [0, 1, 1.8]) {
            const options = { ...baseOptions, algorithm, palette, useOklab, strength };
            const ref = renderReference(48, 40, (x, y) => {
              const src = referenceSampleSource(source, x, y, 48, 40);
              return referenceDitherPixel(src, x, y, options, packed, tile);
            });
            const label = `${algorithm} oklab=${useOklab} strength=${strength}`;
            expect(mismatchedPixels(ref, runDither(source, options).buffer), label).toBe(0);
          }
        }
      }
    }
  });

  it('matches runRisographSeparation for all channels, offsets and gains', () => {
    const source = testImage(48, 40);
    const everyChannel: RisoConfig = {
      paperHex: '#eef4ff',
      layers: CHANNELS.map((channel, i) => ({
        ...DEFAULT_RISO_CONFIG.layers[i % 3]!,
        channel,
        angle: i * 17,
        cellSize: 1 + i * 2,
        offsetX: i * 1.5 - 3,
        offsetY: 2 - i,
        gain: 0.6 + i * 0.3,
      })),
    };
    const paperOnly: RisoConfig = { paperHex: '#123456', layers: [] };
    for (const config of [DEFAULT_RISO_CONFIG, everyChannel, paperOnly]) {
      const packed = packRisoUniforms(config);
      const sample = (x: number, y: number) => referenceSampleSource(source, x, y, 48, 40);
      const ref = renderReference(48, 40, (x, y) =>
        referenceRisoPixel(sample, x, y, 48, 40, packed),
      );
      expect(mismatchedPixels(ref, runRisographSeparation(source, config).buffer)).toBe(0);
    }
  });
});
