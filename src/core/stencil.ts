import { selectStippleInkAndPaper } from './algorithms/stipple';
import type { DitherResult, RGB } from './types';

/** Where the picture is printed: 1 keeps the ink, 0 leaves bare paper. */
export interface StencilMask {
  width: number;
  height: number;
  /** width * height */
  data: Uint8Array;
}

/** A mask with the palette index that shows around it */
export interface Stencil {
  mask: StencilMask;
  paper: number;
}

export type StencilShape = 'words' | 'lattice';

export interface WordSettings {
  /** One row of lettering per line */
  text: string;
  /** Share of the picture to fill, 0.2..2. 1 fits it exactly. */
  size: number;
  /** Lean in degrees, positive to the right */
  slant: number;
  /** Side of the squares the letters are built from, in pixels. 1 keeps them smooth. */
  chunk: number;
  /** Stretches every line to the full width, all equally tall */
  fill: boolean;
}

export interface LatticeSettings {
  /** Holes from left to right */
  across: number;
  /** 1.2..6. 2 makes round holes, more makes them square, less makes them pointed. */
  squareness: number;
  /** 0..1. How much ink is left between the holes. */
  thickness: number;
  /** 0..1. How far rows and columns differ in size. */
  variety: number;
}

export const DEFAULT_WORDS: WordSettings = {
  text: 'SOFT\nNOISE',
  size: 1,
  slant: 12,
  chunk: 1,
  fill: true,
};

export const DEFAULT_LATTICE: LatticeSettings = {
  across: 12,
  squareness: 2.4,
  thickness: 0.15,
  variety: 0.6,
};

/** Tight box around a line's ink, measured from its origin on the baseline */
export interface LineBox {
  left: number;
  right: number;
  ascent: number;
  descent: number;
}

/** Canvas `setTransform` arguments that put a line, drawn at the origin, in its place */
export type LineTransform = [a: number, b: number, c: number, d: number, e: number, f: number];

/** Paper left on each side at size 1 */
const MARGIN = 0.04;
/** Space between lines, as a share of the line height */
const LINE_GAP = 0.12;

/** Arranges lines of lettering in the middle of a width x height picture. */
export function layoutWords(
  lines: LineBox[],
  width: number,
  height: number,
  { size, slant, fill }: Pick<WordSettings, 'size' | 'slant' | 'fill'>,
): LineTransform[] {
  if (lines.length === 0) return [];
  const lean = Math.tan((slant * Math.PI) / 180);
  const roomX = width * (1 - 2 * MARGIN) * size;
  const roomY = height * (1 - 2 * MARGIN) * size;
  const boxes = lines.map((l) => ({
    ...l,
    w: Math.max(1e-6, l.right - l.left),
    h: Math.max(1e-6, l.ascent + l.descent),
  }));
  const rows = lines.length + (lines.length - 1) * LINE_GAP;

  const tallest = Math.max(...boxes.map((b) => b.h));
  const even = Math.min(
    roomY / (rows * tallest),
    ...boxes.map((b) => roomX / (b.w + Math.abs(lean) * b.h)),
  );
  // A steep slant would leave no width for the letters, so the rows get flatter instead.
  const filledRow = Math.min(roomY / rows, (roomX * 0.7) / Math.max(1e-6, Math.abs(lean)));
  const row = fill ? filledRow : even * tallest;
  const top = (height - row * rows) / 2;

  return boxes.map((b, i) => {
    const scaleY = fill ? row / b.h : even;
    const drawn = b.h * scaleY;
    const scaleX = fill ? (roomX - Math.abs(lean) * drawn) / b.w : even;
    const middleY = top + row * (i * (1 + LINE_GAP) + 0.5);
    const baseline = middleY + ((b.ascent - b.descent) * scaleY) / 2;
    // Leaning about its own middle keeps each line centered.
    const e = width / 2 - ((b.left + b.right) / 2) * scaleX - lean * (baseline - middleY);
    return [scaleX, 0, -lean * scaleY, scaleY, e, baseline];
  });
}

/** Enlarges a mask into squares of `chunk` pixels, cut off at the picture's edges. */
export function enlargeMask(
  small: StencilMask,
  chunk: number,
  width: number,
  height: number,
): StencilMask {
  if (chunk === 1 && small.width === width && small.height === height) return small;
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = Math.min(small.height - 1, Math.floor(y / chunk)) * small.width;
    for (let x = 0; x < width; x++) {
      data[y * width + x] = small.data[row + Math.min(small.width - 1, Math.floor(x / chunk))]!;
    }
  }
  return { width, height, data };
}

/** Relative sizes of neighboring holes at full variety. They run forward, then backward. */
const RHYTHM_X = [1.1, 0.4, 1.15, 1.35];
const RHYTHM_Y = [1.6, 0.6, 0.6, 0.6, 1.6];

/** For every pixel along one side, its place in its hole from -1 to 1 */
function holePositions(
  length: number,
  hole: number,
  rhythm: number[],
  variety: number,
): Float32Array {
  const sizes = [...rhythm, ...[...rhythm].reverse()].map((r) => hole * (1 + variety * (r - 1)));
  const out = new Float32Array(length);
  let i = 0;
  let start = 0;
  for (let p = 0; p < length; p++) {
    while (p + 0.5 >= start + sizes[i]!) {
      start += sizes[i]!;
      i = (i + 1) % sizes.length;
    }
    out[p] = ((p + 0.5 - start) / sizes[i]!) * 2 - 1;
  }
  return out;
}

/**
 * Ink left over between a grid of holes. A hole is a superellipse: every point where
 * |x|^n + |y|^n is below a limit, with x and y running from -1 to 1 across its cell.
 */
export function latticeMask(
  width: number,
  height: number,
  { across, squareness, thickness, variety }: LatticeSettings,
): StencilMask {
  const hole = Math.max(2, width / Math.max(1, across));
  const reach = 1 - 0.7 * thickness;
  const toPower = (v: number) => (Math.abs(v) / reach) ** squareness;
  const xs = holePositions(width, hole, RHYTHM_X, variety).map(toPower);
  const ys = holePositions(height, hole, RHYTHM_Y, variety).map(toPower);
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data[y * width + x] = xs[x]! + ys[y]! > 1 ? 1 : 0;
  }
  return { width, height, data };
}

export function invertMask({ width, height, data }: StencilMask): StencilMask {
  return { width, height, data: data.map((v) => 1 - v) };
}

/** The ink to use as paper: the chosen one, or the lightest if none is chosen */
export function resolvePaper(palette: RGB[], chosen: number | null): number {
  return chosen !== null && chosen < palette.length
    ? chosen
    : selectStippleInkAndPaper(palette).paper;
}

/**
 * Leaves only paper outside the mask. Paper is one of the inks, so every export works as before.
 * Stipple dots centered outside the mask are dropped.
 */
export function applyStencil(result: DitherResult, { mask, paper }: Stencil): DitherResult {
  const { width, height } = result.buffer;
  if (mask.width !== width || mask.height !== height) {
    throw new RangeError(
      `Stencil is ${mask.width}x${mask.height}, but the picture is ${width}x${height}`,
    );
  }
  const data = new Uint8ClampedArray(result.buffer.data);
  const indices = new Uint8Array(result.indices);
  const { r, g, b } = result.palette[paper]!;
  for (let i = 0; i < indices.length; i++) {
    if (mask.data[i] !== 0) continue;
    const p = i * 4;
    indices[i] = paper;
    data[p] = r;
    data[p + 1] = g;
    data[p + 2] = b;
    data[p + 3] = 255;
  }
  const out: DitherResult = { ...result, buffer: { width, height, data }, indices };
  if (result.stipples) {
    out.stipples = {
      ...result.stipples,
      points: result.stipples.points.filter(({ x, y }) => {
        const px = Math.max(0, Math.min(width - 1, Math.floor(x)));
        const py = Math.max(0, Math.min(height - 1, Math.floor(y)));
        return mask.data[py * width + px] !== 0;
      }),
    };
  }
  return out;
}
