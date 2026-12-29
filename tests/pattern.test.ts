import { describe, expect, it } from 'vitest';
import { runDither } from '../src/core/algorithms';
import { gridToMatrix, MAX_TONE, previewGrid } from '../src/core/algorithms/pattern';
import { hexToRgb } from '../src/core/color';
import {
  BUILTIN_PATTERNS,
  DEFAULT_PATTERN_BOOK,
  paintCell,
  parseCustomPatterns,
  removeCurrentPattern,
  resizePattern,
  selectPattern,
} from '../src/core/patterns';
import { generateSample } from '../src/core/samples';
import type { DitherOptions, PatternGrid, PixelBuffer } from '../src/core/types';

const photo = generateSample('rotunda-glow', 80, 60);
const options: DitherOptions = {
  algorithm: 'pattern',
  palette: ['#161822', '#00838a', '#ff48b0', '#f7f3e8'].map(hexToRgb),
  serpentine: true,
  strength: 1,
  halftoneCellSize: 6,
  halftoneAngle: 30,
  useOklab: true,
};
const builtin = (id: string) => BUILTIN_PATTERNS.find((p) => p.id === id)!;
const print = (pattern: PatternGrid | undefined, source: PixelBuffer = photo) =>
  runDither(source, { ...options, pattern }).indices;

function gray(level: number): PixelBuffer {
  const data = new Uint8ClampedArray(16 * 16 * 4).fill(level);
  for (let p = 3; p < data.length; p += 4) data[p] = 255;
  return { width: 16, height: 16, data };
}

describe('pattern engine', () => {
  it.each([4, 8] as const)('prints exactly like the Bayer engine with its %i grid', (size) => {
    const bayer = runDither(photo, { ...options, algorithm: `bayer-${size}` }).indices;
    expect(print(builtin(`bayer-${size}`))).toEqual(bayer);
  });

  it('prints flat areas from a grid of one tone, whatever that tone is', () => {
    const plain = runDither(photo, { ...options, algorithm: 'bayer-8', strength: 0 }).indices;
    for (const tone of [0, 31, MAX_TONE]) {
      expect(print({ size: 4, cells: new Array<number>(16).fill(tone) })).toEqual(plain);
    }
  });

  it('lights the lighter squares up first', () => {
    const cells = Array.from({ length: 16 }, (_, i) => i * 4);
    const twoInks = { ...options, palette: ['#000000', '#ffffff'].map(hexToRgb), useOklab: false };
    const lit = (level: number) => {
      const { indices } = runDither(gray(level), { ...twoInks, pattern: { size: 4, cells } });
      return cells.map((_, i) => indices[Math.floor(i / 4) * 16 + (i % 4)]!);
    };
    const counts = [70, 100, 128, 150, 185].map((level) => {
      const on = lit(level);
      // Once a square is lit, every lighter one is too.
      expect(on).toEqual([...on].sort());
      return on.filter(Boolean).length;
    });
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(new Set(counts).size).toBe(counts.length);
  });

  it('works without a pattern', () => {
    expect(print(undefined)).toEqual(print(builtin('diagonal-4')));
  });
});

describe('gridToMatrix', () => {
  it.each(BUILTIN_PATTERNS.map((p) => p.id))('keeps the brightness with %s', (id) => {
    const matrix = gridToMatrix(builtin(id));
    expect(matrix.reduce((a, b) => a + b)).toBeCloseTo(0, 5);
    expect(Math.max(...matrix.map(Math.abs))).toBeLessThanOrEqual(0.5);
  });

  it('only looks at the order of the tones', () => {
    const cells = Array.from({ length: 16 }, (_, i) => (i * 7) % 16);
    expect(gridToMatrix({ size: 4, cells: cells.map((c) => c * 3 + 5) })).toEqual(
      gridToMatrix({ size: 4, cells }),
    );
  });
});

describe('starting points', () => {
  it('have unique ids, whole tones and the right number of squares', () => {
    expect(new Set(BUILTIN_PATTERNS.map((p) => p.id)).size).toBe(BUILTIN_PATTERNS.length);
    for (const { size, cells } of BUILTIN_PATTERNS) {
      expect(cells).toHaveLength(size * size);
      expect(cells.every((t) => Number.isInteger(t) && t >= 0 && t <= MAX_TONE)).toBe(true);
    }
  });

  it('draw what their names say', () => {
    const row = (id: string, y: number) => builtin(id).cells.slice(y * 4, y * 4 + 4);
    expect([0, 1, 2, 3].map((y) => row('diagonal-4', y))).toEqual([
      [0, 21, 42, 63],
      [63, 0, 21, 42],
      [42, 63, 0, 21],
      [21, 42, 63, 0],
    ]);
    // The cross is lightest where its arms meet, the dot in its middle four squares.
    expect(builtin('cross-4').cells.indexOf(MAX_TONE)).toBe(2 * 4 + 2);
    const dot = builtin('dot-4').cells;
    const lightest = [...dot].sort((a, b) => b - a).slice(0, 4);
    expect([5, 6, 9, 10].map((i) => dot[i]!).sort((a, b) => b - a)).toEqual(lightest);
  });
});

describe('previewGrid', () => {
  it('lights more pixels with every step', () => {
    const { width, height, data } = previewGrid(builtin('bayer-4'), 7, 16);
    expect([width, height]).toEqual([112, 16]);
    const lit = new Array<number>(7).fill(0);
    for (let i = 0; i < width * height; i++) {
      if (data[i * 4]! > 128) lit[Math.floor((i % width) / 16)]!++;
    }
    expect(lit).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => (n * 256) / 8));
  });
});

describe('pattern book', () => {
  const painted = paintCell(DEFAULT_PATTERN_BOOK, 0, 63);

  it('copies a starting point on the first dab and keeps painting on the copy', () => {
    const before = structuredClone(BUILTIN_PATTERNS);
    const twice = paintCell(painted, 1, 9);
    expect(twice.custom).toHaveLength(1);
    expect(twice.current).toMatchObject({ id: 'custom-1', name: 'Diagonal (edited)', size: 4 });
    expect(twice.current.cells.slice(0, 3)).toEqual([63, 9, 42]);
    expect(BUILTIN_PATTERNS).toEqual(before);
  });

  it('makes no copy when the square already has the tone', () => {
    expect(paintCell(DEFAULT_PATTERN_BOOK, 3, 63)).toBe(DEFAULT_PATTERN_BOOK);
  });

  it('switches a starting point to its other size without copying it', () => {
    const big = resizePattern(DEFAULT_PATTERN_BOOK, 8);
    expect(big).toEqual({ current: builtin('diagonal-8'), custom: [] });
    expect(resizePattern(big, 4)).toEqual(DEFAULT_PATTERN_BOOK);
  });

  it('repeats a painted 4x4 in 8x8, which prints the same, and cuts it back', () => {
    const big = resizePattern(painted, 8);
    expect(big.current.cells).toHaveLength(64);
    expect(print(big.current)).toEqual(print(painted.current));
    expect(resizePattern(big, 4)).toEqual(painted);
  });

  it('falls back to the first starting point once the last pattern is deleted', () => {
    expect(removeCurrentPattern(painted)).toEqual(DEFAULT_PATTERN_BOOK);
    expect(removeCurrentPattern(DEFAULT_PATTERN_BOOK)).toBe(DEFAULT_PATTERN_BOOK);
  });

  it('reads back saved patterns and skips damaged ones', () => {
    const good = painted.current;
    const bad = [
      null,
      { ...good, id: 'bayer-4' },
      { ...good, id: 'custom-2', name: 5 },
      { ...good, id: 'custom-3', size: 8 },
      { ...good, id: 'custom-4', size: 5 },
      { ...good, id: 'custom-5', cells: good.cells.map(() => 64) },
      { ...good, id: 'custom-6', cells: good.cells.map(() => 0.5) },
    ];
    const read = parseCustomPatterns(JSON.stringify([good, ...bad]));
    expect(read).toEqual([good]);
    expect(selectPattern({ ...DEFAULT_PATTERN_BOOK, custom: read }, good.id).current).toEqual(good);
  });
});

describe('Diamond Stitch', () => {
  it.each([4, 8] as const)('lights its crossings before the threads between them at %dpx', (size) => {
    const { cells } = builtin(`diamond-${size}`);
    const first = cells.flatMap((tone, i) => (tone === 63 ? [[i % size, Math.floor(i / size)]] : []));
    expect(first).toEqual([
      [size / 2, 0],
      [0, size / 2],
    ]);
    const next = Math.max(...cells.filter((tone) => tone < 63));
    cells.forEach((tone, i) => {
      if (tone !== next) return;
      const away = Math.abs((i % size) - size / 2) + Math.abs(Math.floor(i / size) - size / 2);
      expect(away).toBe(size / 2);
    });
  });
});
