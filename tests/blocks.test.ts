import { describe, expect, it } from 'vitest';
import { applyColorBlocks, DEFAULT_BLOCKS, type BlockSettings } from '../src/core/blocks';
import { generateSample } from '../src/core/samples';
import type { PixelBuffer } from '../src/core/types';

const photo = generateSample('rotunda-glow', 90, 70);
const blocks = (changes: Partial<BlockSettings> = {}, source = photo) =>
  applyColorBlocks(source, { ...DEFAULT_BLOCKS, ...changes });
const colorAt = ({ width, data }: PixelBuffer, x: number, y: number) =>
  [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)].join();
/** How many neighbors along the rows differ */
const edges = (picture: PixelBuffer) => {
  let count = 0;
  for (let y = 0; y < picture.height; y++) {
    for (let x = 1; x < picture.width; x++) {
      if (colorAt(picture, x, y) !== colorAt(picture, x - 1, y)) count++;
    }
  }
  return count;
};

describe('applyColorBlocks', () => {
  it('gives every even block the average color of its place', () => {
    const out = blocks({ size: 10, variety: 0, scatter: 0 });
    for (const [bx, by] of [[0, 0], [30, 20], [80, 60]] as const) {
      const sum = [0, 0, 0];
      const colors = new Set<string>();
      for (let y = by; y < by + 10; y++) {
        for (let x = bx; x < bx + 10; x++) {
          for (let c = 0; c < 3; c++) sum[c]! += photo.data[(y * 90 + x) * 4 + c]!;
          colors.add(colorAt(out, x, y));
        }
      }
      expect([...colors]).toEqual([
        [...Uint8ClampedArray.from(sum, (s) => s / 100)].join(),
      ]);
    }
  });

  it('is repeatable, and different for another seed', () => {
    expect(blocks()).toEqual(blocks());
    expect(blocks({ seed: 2 }).data).not.toEqual(blocks().data);
  });

  it('uses finer and coarser blocks when sizes are mixed', () => {
    const flat = { variety: 0, scatter: 0 };
    const sizes = [5, 10, 20].map((size) => edges(blocks({ ...flat, size: size === 5 ? 4 : size })));
    expect(sizes[0]).toBeGreaterThan(sizes[1]!);
    expect(sizes[1]).toBeGreaterThan(sizes[2]!);
    expect(blocks({ variety: 1, scatter: 0 }).data).not.toEqual(blocks(flat).data);
  });

  it('keeps flat pictures flat, whatever the settings', () => {
    const data = new Uint8ClampedArray(50 * 30 * 4).fill(120);
    const flat = { width: 50, height: 30, data };
    for (const size of [2, 7, 40]) {
      expect(blocks({ size, variety: 1, scatter: 1 }, flat)).toEqual(flat);
    }
  });

  it('works on pictures smaller than a block', () => {
    const tiny = generateSample('sphere-wedge', 5, 3);
    const out = blocks({ size: 40, variety: 1, scatter: 1 }, tiny);
    expect(edges(out)).toBe(0);
    expect(out.data).toHaveLength(60);
  });

  it('keeps transparency and leaves hidden colors out of the average', () => {
    const data = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i++) data.set(i % 2 ? [200, 100, 50, 255] : [0, 255, 0, 0], i * 4);
    const out = blocks({ size: 4, variety: 0, scatter: 0 }, { width: 4, height: 4, data });
    for (let i = 0; i < 16; i++) {
      expect([...out.data.subarray(i * 4, i * 4 + 4)]).toEqual([200, 100, 50, i % 2 ? 255 : 0]);
    }
  });

  it('does not change the picture it is given', () => {
    const before = new Uint8ClampedArray(photo.data);
    blocks({ variety: 1, scatter: 1 });
    expect(photo.data).toEqual(before);
  });
});
