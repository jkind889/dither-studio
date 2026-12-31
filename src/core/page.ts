import type { PixelBuffer, RGB } from './types';

/** How large an exported picture is */
export interface PageSize {
  width: number;
  height: number;
  /** Pixels per inch on paper, or null for a picture that stays on screens */
  ppi: number | null;
}

export type PageId = 'picture' | 'tabloid' | 'screen';

/** Upright. `picture` is missing because it follows the picture itself. */
const UPRIGHT: Record<Exclude<PageId, 'picture'>, PageSize> = {
  tabloid: { width: 3300, height: 5100, ppi: 300 },
  screen: { width: 1200, height: 1610, ppi: null },
};

export const PAGES: { id: PageId; name: string }[] = [
  { id: 'picture', name: "Picture's own size" },
  { id: 'tabloid', name: '11 × 17 in, for print' },
  { id: 'screen', name: '1200 × 1610 px, for screens' },
];

/** Null for the picture's own size */
export function getPage(id: PageId, isLandscape: boolean): PageSize | null {
  if (id === 'picture') return null;
  const { width, height, ppi } = UPRIGHT[id];
  return isLandscape ? { width: height, height: width, ppi } : { width, height, ppi };
}

/**
 * Pixel scale counts pixels of a picture whose long side is this. Larger pages get larger dots, so
 * the same settings look the same on every page.
 */
export const REFERENCE_SIDE = 960;

/** Divisors this close to the wanted dot size are preferred, because then no dot is cut off. */
const SNAP = 0.15;

export interface PageLayout {
  /** Exported pixels per dithered pixel, on each side */
  cell: number;
  /** Dithered pixels that cover the page. The last column and row may stick out. */
  columns: number;
  rows: number;
}

export function layoutPage(
  { width, height }: PageSize,
  pixelScale: number,
  reference = REFERENCE_SIDE,
): PageLayout {
  const wanted = pixelScale * Math.max(1, Math.max(width, height) / reference);
  let cell = Math.max(1, Math.round(wanted));
  let nearest = Infinity;
  for (let c = 1; c <= wanted * (1 + SNAP); c++) {
    const off = Math.abs(c - wanted) / wanted;
    if (width % c === 0 && height % c === 0 && off <= SNAP && off < nearest) {
      cell = c;
      nearest = off;
    }
  }
  return { cell, columns: Math.ceil(width / cell), rows: Math.ceil(height / cell) };
}

/** Widest border, as a share of the page's short side */
export const MAX_BORDER = 0.2;

/** A border of whole dots, in exported pixels, so that the picture inside is not cut mid-dot */
export function snapBorder({ width, height }: PageSize, share: number, cell: number): number {
  return Math.round((Math.min(width, height) * share) / cell) * cell;
}

/** What the border leaves for the picture */
export function insideBorder({ width, height, ppi }: PageSize, border: number): PageSize {
  return { width: width - 2 * border, height: height - 2 * border, ppi };
}

/** The picture with `size` pixels added on every side, see-through without a color */
export function addBorder(picture: PixelBuffer, size: number, color: RGB | null): PixelBuffer {
  if (size === 0) return picture;
  const width = picture.width + 2 * size;
  const height = picture.height + 2 * size;
  const data = new Uint8ClampedArray(width * height * 4);
  if (color) {
    for (let p = 0; p < data.length; p += 4) {
      data[p] = color.r;
      data[p + 1] = color.g;
      data[p + 2] = color.b;
      data[p + 3] = 255;
    }
  }
  const stride = picture.width * 4;
  for (let y = 0; y < picture.height; y++) {
    const row = picture.data.subarray(y * stride, (y + 1) * stride);
    data.set(row, ((y + size) * width + size) * 4);
  }
  return { width, height, data };
}

/** Share of the picture, 0..1 on each side, that stays when it fills the page */
export function visibleShare(
  picture: { width: number; height: number },
  page: { width: number; height: number },
): { x: number; y: number } {
  const ratio = page.width / page.height / (picture.width / picture.height);
  return { x: Math.min(1, ratio), y: Math.min(1, 1 / ratio) };
}

/** Which source pixels one row or column of dots reads, and how much of each */
interface Reach {
  first: number;
  weights: Float32Array;
}

/** Averages over each dot. When a dot is smaller than a pixel, it blends the nearest two. */
function reaches(
  count: number,
  cell: number,
  pageLength: number,
  start: number,
  visible: number,
  sourceLength: number,
): Reach[] {
  const perPixel = visible / pageLength;
  return Array.from({ length: count }, (_, i) => {
    const from = start + i * cell * perPixel;
    const to = start + Math.min((i + 1) * cell, pageLength) * perPixel;
    const half = Math.max(1, to - from) / 2;
    const middle = (from + to) / 2;
    const low = Math.max(0, middle - half);
    const high = Math.min(sourceLength, middle + half);
    const first = Math.min(sourceLength - 1, Math.floor(low + 1e-6));
    const last = Math.max(first, Math.min(sourceLength - 1, Math.ceil(high - 1e-6) - 1));
    const weights = new Float32Array(last - first + 1);
    let sum = 0;
    for (let p = first; p <= last; p++) {
      const covered = Math.max(0, Math.min(high, p + 1) - Math.max(low, p));
      weights[p - first] = covered;
      sum += covered;
    }
    if (sum > 0) for (let k = 0; k < weights.length; k++) weights[k]! /= sum;
    else weights[0] = 1;
    return { first, weights };
  });
}

/**
 * Fills the page with the picture, one pixel per dot, cropping whatever does not fit. `position`
 * says which part stays: 0 the left or top, 1 the right or bottom.
 */
export function fillPage(
  source: PixelBuffer,
  page: PageSize,
  { cell, columns, rows }: PageLayout,
  position: number,
): PixelBuffer {
  const share = visibleShare(source, page);
  const along = (length: number, part: number) => ({
    start: length * (1 - part) * position,
    visible: length * part,
  });
  const h = along(source.width, share.x);
  const v = along(source.height, share.y);
  const across = reaches(columns, cell, page.width, h.start, h.visible, source.width);
  const down = reaches(rows, cell, page.height, v.start, v.visible, source.height);

  const top = down[0]!.first;
  const lastDown = down[rows - 1]!;
  const lines = lastDown.first + lastDown.weights.length - top;
  // Squeezed sideways first, then downwards
  const narrow = new Float32Array(columns * lines * 4);
  for (let y = 0; y < lines; y++) {
    const row = (top + y) * source.width;
    for (let x = 0; x < columns; x++) {
      const { first, weights } = across[x]!;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < weights.length; k++) {
        const p = (row + first + k) * 4;
        const w = weights[k]!;
        r += source.data[p]! * w;
        g += source.data[p + 1]! * w;
        b += source.data[p + 2]! * w;
        a += source.data[p + 3]! * w;
      }
      const to = (y * columns + x) * 4;
      narrow[to] = r;
      narrow[to + 1] = g;
      narrow[to + 2] = b;
      narrow[to + 3] = a;
    }
  }

  const data = new Uint8ClampedArray(columns * rows * 4);
  const stride = columns * 4;
  const line = new Float32Array(stride);
  for (let y = 0; y < rows; y++) {
    const { first, weights } = down[y]!;
    line.fill(0);
    for (let k = 0; k < weights.length; k++) {
      const from = (first + k - top) * stride;
      const w = weights[k]!;
      for (let i = 0; i < stride; i++) line[i]! += narrow[from + i]! * w;
    }
    data.set(line, y * stride);
  }
  return { width: columns, height: rows, data };
}

export interface Border {
  /** In exported pixels */
  size: number;
  hex: string;
}

/** Gives a vector picture the size of the page. Dots that stick out are cut off. */
export function sizeSvg(svg: string, page: PageSize, border?: Border | null): string {
  const { width, height, ppi } = page;
  const length = (px: number) => (ppi ? `${Number((px / ppi).toFixed(4))}in` : String(px));
  const sheet = `viewBox="0 0 ${width} ${height}" width="${length(width)}" height="${length(height)}"`;
  const measures = /viewBox="[^"]*" width="[^"]*" height="[^"]*"/;
  if (!border?.size) return svg.replace(measures, sheet);
  const inside = insideBorder(page, border.size);
  const picture = svg.replace(
    measures,
    `x="${border.size}" y="${border.size}" width="${inside.width}" height="${inside.height}" ` +
      `viewBox="0 0 ${inside.width} ${inside.height}"`,
  );
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" ${sheet}>`,
    `<rect width="${width}" height="${height}" fill="${border.hex}"/>`,
    picture,
    '</svg>',
  ].join('\n');
}
