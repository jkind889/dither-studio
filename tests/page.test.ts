import { describe, expect, it } from 'vitest';
import { fillPage, getPage, layoutPage, sizeSvg, visibleShare } from '../src/core/page';
import { withPpi } from '../src/core/pngPpi';
import type { PixelBuffer } from '../src/core/types';

function picture(width: number, height: number, at: (x: number, y: number) => number): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = at(x, y);
      data.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}
const reds = ({ data }: PixelBuffer) => Array.from(data).filter((_, i) => i % 4 === 0);

describe('page sizes', () => {
  it('knows 11 × 17 inches both ways up', () => {
    expect(getPage('tabloid', false)).toEqual({ width: 3300, height: 5100, ppi: 300 });
    expect(getPage('tabloid', true)).toEqual({ width: 5100, height: 3300, ppi: 300 });
    expect(getPage('picture', true)).toBeNull();
  });

  it('fits whole dots on 11 × 17 inches at every scale, each larger than the last', () => {
    const page = getPage('tabloid', false)!;
    const cells = [0.5, 1, 2, 3, 4, 5, 6].map((scale) => {
      const { cell, columns, rows } = layoutPage(page, scale);
      expect([columns * cell, rows * cell]).toEqual([3300, 5100]);
      return cell;
    });
    expect(cells).toEqual([...new Set(cells)].sort((a, b) => a - b));
  });

  it('always covers a page that no dot divides', () => {
    const page = getPage('screen', false)!;
    for (const scale of [0.5, 1, 2, 3, 4, 5, 6]) {
      const { cell, columns, rows } = layoutPage(page, scale);
      expect(columns * cell - page.width).toBeGreaterThanOrEqual(0);
      expect(columns * cell - page.width).toBeLessThan(cell);
      expect(rows * cell - page.height).toBeGreaterThanOrEqual(0);
      expect(rows * cell - page.height).toBeLessThan(cell);
    }
  });
});

describe('fillPage', () => {
  it('averages the pixels under each dot', () => {
    const source = picture(4, 2, (x) => [0, 100, 200, 40][x]!);
    const page = { width: 4, height: 2, ppi: null };
    const out = fillPage(source, page, { cell: 2, columns: 2, rows: 1 }, 0.5);
    expect(reds(out)).toEqual([50, 120]);
  });

  it('crops the longer side at the chosen position', () => {
    const source = picture(4, 1, (x) => x * 10);
    const page = { width: 2, height: 1, ppi: null };
    const layout = { cell: 1, columns: 2, rows: 1 };
    expect(reds(fillPage(source, page, layout, 0))).toEqual([0, 10]);
    expect(reds(fillPage(source, page, layout, 0.5))).toEqual([10, 20]);
    expect(reds(fillPage(source, page, layout, 1))).toEqual([20, 30]);
    expect(visibleShare(source, page)).toEqual({ x: 0.5, y: 1 });
  });

  it('blends smoothly when the page is larger than the picture', () => {
    const source = picture(2, 2, (x) => x * 200);
    const page = { width: 8, height: 8, ppi: null };
    const row = reds(fillPage(source, page, { cell: 1, columns: 8, rows: 8 }, 0.5)).slice(0, 8);
    expect(row[0]).toBe(0);
    expect(row[7]).toBe(200);
    expect(row).toEqual([...row].sort((a, b) => a - b));
    expect(new Set(row).size).toBeGreaterThan(4);
  });
});

describe('export sizes', () => {
  const svg = '<svg viewBox="0 0 30 40" width="30" height="40"><rect width="30" height="40"/></svg>';

  it('gives vector pictures their size on paper', () => {
    expect(sizeSvg(svg, { width: 3300, height: 5100, ppi: 300 })).toBe(
      '<svg viewBox="0 0 3300 5100" width="11in" height="17in"><rect width="30" height="40"/></svg>',
    );
    expect(sizeSvg(svg, { width: 1200, height: 1610, ppi: null })).toContain('width="1200"');
  });

  it('notes the resolution right after the PNG header', () => {
    const png = Uint8Array.from({ length: 50 }, (_, i) => i);
    const out = withPpi(png, 300);
    expect(out.length).toBe(71);
    expect(Array.from(out.subarray(33, 54))).toEqual([
      // The last four bytes are the checksum of a 300 ppi chunk.
      0, 0, 0, 9, 112, 72, 89, 115, 0, 0, 46, 35, 0, 0, 46, 35, 1, 120, 165, 63, 118,
    ]);
    expect(Array.from(out.subarray(54))).toEqual(Array.from(png.subarray(33)));
  });
});
