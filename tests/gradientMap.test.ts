import { describe, expect, it } from 'vitest';
import { hexToRgb, rgbToOklab } from '../src/core/color';
import {
  applyGradientMap,
  buildGradientLut,
  DEFAULT_GRADIENT_STOPS,
  reverseStops,
  MAX_GRADIENT_STOPS,
  sampleGradient,
  stopsFromInks,
  type GradientStop,
} from '../src/core/gradientMap';

const stop = (position: number, hex: string): GradientStop => ({ id: `${position}-${hex}`, position, hex });
const BLACK_WHITE = [stop(0, '#000000'), stop(1, '#ffffff')];

describe('sampleGradient', () => {
  it('returns each stop color exactly at its position', () => {
    for (const s of DEFAULT_GRADIENT_STOPS) {
      expect(sampleGradient(DEFAULT_GRADIENT_STOPS, s.position)).toEqual(hexToRgb(s.hex));
    }
  });

  it('holds the end colors beyond the outermost stops', () => {
    const stops = [stop(0.3, '#102030'), stop(0.7, '#d0e0f0')];
    expect(sampleGradient(stops, 0)).toEqual(hexToRgb('#102030'));
    expect(sampleGradient(stops, 1)).toEqual(hexToRgb('#d0e0f0'));
  });

  it('does not depend on the order stops are listed in', () => {
    const shuffled = [...DEFAULT_GRADIENT_STOPS].reverse();
    expect(buildGradientLut(shuffled)).toEqual(buildGradientLut(DEFAULT_GRADIENT_STOPS));
  });

  it('blends halfway in OKLab lightness', () => {
    expect(rgbToOklab(sampleGradient(BLACK_WHITE, 0.5)).L).toBeCloseTo(0.5, 2);
  });

  it('makes a hard edge from two stops at one position', () => {
    const stops = [stop(0, '#000000'), stop(0.5, '#000000'), stop(0.5, '#ffffff'), stop(1, '#ffffff')];
    expect(sampleGradient(stops, 0.499).r).toBe(0);
    expect(sampleGradient(stops, 0.5).r).toBe(255);
  });

  it('copes with every stop at the same position', () => {
    const lut = buildGradientLut([stop(0.5, '#ff0000'), stop(0.5, '#0000ff')]);
    expect(Array.from(lut.slice(0, 3))).toEqual([255, 0, 0]);
    expect(Array.from(lut.slice(-3))).toEqual([0, 0, 255]);
  });

  it('rejects an empty gradient', () => {
    expect(() => sampleGradient([], 0.5)).toThrow(RangeError);
  });
});

describe('reverseStops', () => {
  it('swaps shadows and highlights, and undoes itself', () => {
    const reversed = reverseStops(DEFAULT_GRADIENT_STOPS);
    expect(sampleGradient(reversed, 0)).toEqual(hexToRgb('#f7f3e8'));
    expect(reverseStops(reversed)).toEqual(DEFAULT_GRADIENT_STOPS);
  });
});

describe('applyGradientMap', () => {
  it('leaves grays unchanged under a black-to-white gradient', () => {
    const lut = buildGradientLut(BLACK_WHITE);
    for (let i = 0; i < 256; i++) {
      for (let c = 0; c < 3; c++) expect(Math.abs(lut[i * 3 + c]! - i)).toBeLessThanOrEqual(1);
    }
  });

  it('maps black and white to the ends, keeps alpha and leaves the source alone', () => {
    const data = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 40]);
    const source = { width: 2, height: 1, data };
    const out = applyGradientMap(source, DEFAULT_GRADIENT_STOPS);
    expect(Array.from(out.data)).toEqual([0x16, 0x18, 0x22, 255, 0xf7, 0xf3, 0xe8, 40]);
    expect(Array.from(data)).toEqual([0, 0, 0, 255, 255, 255, 255, 40]);
  });

  it('gives colors of equal luminance the same result', () => {
    const data = new Uint8ClampedArray([200, 0, 0, 255, 43, 43, 43, 255]);
    const out = applyGradientMap({ width: 2, height: 1, data }, DEFAULT_GRADIENT_STOPS).data;
    expect(Array.from(out.slice(0, 4))).toEqual(Array.from(out.slice(4)));
  });
});

describe('stopsFromInks', () => {
  it('places each ink at its own lightness, darkest first', () => {
    const stops = stopsFromInks(['#ffe83d', '#04002b', '#ff3518', '#5b2fd6'])!;
    expect(stops.map((s) => s.hex)).toEqual(['#04002b', '#5b2fd6', '#ff3518', '#ffe83d']);
    for (const { hex, position } of stops) {
      expect(position).toBeCloseTo(rgbToOklab(hexToRgb(hex)).L, 2);
    }
    expect(new Set(stops.map((s) => s.id)).size).toBe(4);
  });

  it('has no gradient for too few or too many inks', () => {
    expect(stopsFromInks(['#000000'])).toBeNull();
    expect(stopsFromInks(Array<string>(MAX_GRADIENT_STOPS + 1).fill('#808080'))).toBeNull();
  });
});
