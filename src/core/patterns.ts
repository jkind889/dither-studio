import { generateBayerMatrix } from './algorithms/bayer';
import { diagonalGrid, gridFromKeys, MAX_TONE } from './algorithms/pattern';
import {
  appendItem,
  editItem,
  isCustomId,
  parseItems,
  removeCurrentItem,
  selectItem,
  type Book,
} from './book';
import type { PatternGrid } from './types';

export interface Pattern extends PatternGrid {
  id: string;
  name: string;
}

export type PatternBook = Book<Pattern>;

export const PATTERN_SIZES = [4, 8] as const;
type Size = PatternGrid['size'];

/** A plus sign that grows until its arms meet the next one */
function crossGrid(size: Size): PatternGrid {
  const away = (v: number) => Math.abs(v - size / 2);
  return gridFromKeys(size, (x, y) => {
    const near = Math.min(away(x), away(y));
    return near * size + Math.max(away(x), away(y));
  });
}

/** Two threads across, two down, like a basket. Each grows from its middle. */
function weaveGrid(size: Size): PatternGrid {
  const thread = size / 2;
  const away = (v: number) => Math.abs((v % thread) - Math.floor(thread / 2));
  return gridFromKeys(size, (x, y) => {
    const runsAcross = Math.floor(x / thread) === Math.floor(y / thread);
    return runsAcross ? away(y) * size + away(x) : away(x) * size + away(y);
  });
}

/** Diagonal threads that cross in a diamond lattice. The crossings light up first, as lone dots. */
function diamondGrid(size: Size): PatternGrid {
  const half = size / 2;
  return gridFromKeys(size, (x, y) => {
    const away = Math.abs(x - half) + Math.abs(y - half);
    const isCrossing = away === half && (x === half || y === half);
    if (isCrossing) return -1;
    // Pixels just inside a diamond follow the ones just outside it.
    return Math.abs(half - away) + (away < half ? 0.5 : 0);
  });
}

/** One round dot that winds outwards a pixel at a time: a small halftone */
function dotGrid(size: Size): PatternGrid {
  const middle = (size - 1) / 2;
  return gridFromKeys(size, (x, y) => {
    const dx = x - middle;
    const dy = y - middle;
    return Math.hypot(dx, dy) + (Math.atan2(dy, dx) + Math.PI) / 100;
  });
}

function bayerGrid(size: Size): PatternGrid {
  const cells = Array.from(generateBayerMatrix(size), (v) => Math.floor((v + 0.5) * 64));
  return { size, cells };
}

/** Every square alike, which turns dithering off until something is painted */
function blankGrid(size: Size): PatternGrid {
  return { size, cells: new Array<number>(size * size).fill(Math.floor(MAX_TONE / 2)) };
}

const STARTING_POINTS: [kind: string, name: string, make: (size: Size) => PatternGrid][] = [
  ['diagonal', 'Diagonal', diagonalGrid],
  ['cross', 'Crosses', crossGrid],
  ['weave', 'Weave', weaveGrid],
  ['diamond', 'Diamond Stitch', diamondGrid],
  ['dot', 'Round Dot', dotGrid],
  ['bayer', 'Bayer', bayerGrid],
  ['blank', 'Blank', blankGrid],
];

/** Each starting point in every size. Ids end in the size. */
export const BUILTIN_PATTERNS: Pattern[] = PATTERN_SIZES.flatMap((size) =>
  STARTING_POINTS.map(([kind, name, make]) => ({ id: `${kind}-${size}`, name, ...make(size) })),
);

export const DEFAULT_PATTERN_BOOK: PatternBook = { current: BUILTIN_PATTERNS[0]!, custom: [] };

export function selectPattern(book: PatternBook, id: string): PatternBook {
  return selectItem(book, BUILTIN_PATTERNS, id);
}

/** Switches to this grid, kept as a new painted pattern unless one already looks the same. */
export function addPattern(book: PatternBook, name: string, grid: PatternGrid): PatternBook {
  const same = [...BUILTIN_PATTERNS, ...book.custom].find(
    (p) => p.size === grid.size && p.cells.every((tone, i) => tone === grid.cells[i]),
  );
  return same
    ? { ...book, current: same }
    : appendItem(book, { id: '', name, size: grid.size, cells: grid.cells });
}

/** Gives one square a new tone. The same book comes back if it already had it. */
export function paintCell(book: PatternBook, index: number, tone: number): PatternBook {
  if (book.current.cells[index] === tone) return book;
  return editItem(book, (p) => ({
    ...p,
    cells: p.cells.map((t, i) => (i === index ? tone : t)),
  }));
}

/**
 * Switches a starting point to its other size. A painted pattern is repeated to fill 8x8, or cut
 * down to its top left corner for 4x4.
 */
export function resizePattern(book: PatternBook, size: Size): PatternBook {
  const { current } = book;
  if (current.size === size) return book;
  if (BUILTIN_PATTERNS.includes(current)) {
    return selectPattern(book, current.id.replace(/\d+$/, String(size)));
  }
  return editItem(book, (p) => ({
    ...p,
    size,
    cells: Array.from({ length: size * size }, (_, i) => {
      const x = (i % size) % p.size;
      const y = Math.floor(i / size) % p.size;
      return p.cells[y * p.size + x]!;
    }),
  }));
}

/** Deletes the painted pattern in use and switches to a neighbour. Starting points stay. */
export function removeCurrentPattern(book: PatternBook): PatternBook {
  return removeCurrentItem(book, DEFAULT_PATTERN_BOOK.current);
}

function isTone(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= MAX_TONE;
}

export function isPatternGrid(value: unknown): value is PatternGrid {
  if (typeof value !== 'object' || value === null) return false;
  const { size, cells } = value as Partial<Record<keyof PatternGrid, unknown>>;
  return (
    (size === 4 || size === 8) &&
    Array.isArray(cells) &&
    cells.length === size * size &&
    cells.every(isTone)
  );
}

/** Reads patterns saved with JSON.stringify, leaving out any that are damaged. */
export function parseCustomPatterns(text: string | null): Pattern[] {
  return parseItems(text, (value) => {
    const { id, name } = value;
    return isCustomId(id) && typeof name === 'string' && isPatternGrid(value)
      ? { id, name, size: value.size, cells: value.cells }
      : null;
  });
}
