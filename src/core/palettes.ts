import {
  adoptItems,
  appendItem,
  editItem,
  isCustomId,
  parseItems,
  removeCurrentItem,
  renameCurrentItem,
  selectItem,
  type Book,
} from './book';
import {
  BUILTIN_PALETTES,
  hexToRgb,
  MAX_INKS,
  MIN_INKS,
  relativeLuminance,
  rgbToOklab,
} from './color';
import type { OKLab, Palette } from './types';

export type PaletteBook = Book<Palette>;

export const DEFAULT_PALETTE_BOOK: PaletteBook = { current: BUILTIN_PALETTES[0]!, custom: [] };

/** Switches to a built-in or custom palette. An unknown id changes nothing. */
export function selectPalette(book: PaletteBook, id: string): PaletteBook {
  return selectItem(book, BUILTIN_PALETTES, id);
}

/** Switches to these colors, kept as a new custom palette unless one already has them. */
export function addPalette(book: PaletteBook, name: string, colors: string[]): PaletteBook {
  const key = colors.join().toLowerCase();
  const same = [...BUILTIN_PALETTES, ...book.custom].find(
    (p) => p.colors.join().toLowerCase() === key,
  );
  return same ? { ...book, current: same } : appendItem(book, { id: '', name, colors });
}

/** Changes the palette in use. A built-in one is copied first, and stays as it was. */
export function editPalette(
  book: PaletteBook,
  edit: (colors: string[]) => string[],
): PaletteBook {
  // A preset's description would not fit the edited copy.
  return editItem(book, ({ id, name, colors }) => ({ id, name, colors: edit(colors) }));
}

/** Renames the custom palette in use. Built-in ones, and blank names, change nothing. */
export const renameCurrentPalette: (book: PaletteBook, name: string) => PaletteBook =
  renameCurrentItem;

/** Deletes the custom palette in use and switches to a neighbour. Built-in ones stay. */
export function removeCurrentPalette(book: PaletteBook): PaletteBook {
  return removeCurrentItem(book, DEFAULT_PALETTE_BOOK.current);
}

/** Text to keep between visits. Read it back with `parseCustomPalettes`. */
export function serializeCustomPalettes(custom: Palette[]): string {
  return JSON.stringify(custom.map(({ id, name, colors }) => ({ id, name, colors })));
}

export function isInkList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= MIN_INKS &&
    value.length <= MAX_INKS &&
    value.every((c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c))
  );
}

/** Reads saved palettes, leaving out any that are damaged. */
export function parseCustomPalettes(text: string | null): Palette[] {
  return parseItems(text, ({ id, name, colors }) =>
    isCustomId(id) && typeof name === 'string' && isInkList(colors) ? { id, name, colors } : null,
  );
}

export const adoptCustomPalettes: (book: PaletteBook, custom: Palette[]) => PaletteBook =
  adoptItems;

const toLab = (hex: string): OKLab => rgbToOklab(hexToRgb(hex));

function distance(a: OKLab, b: OKLab): number {
  return Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
}

/** Position of the candidate that looks least like any of the chosen colors */
function furthestFrom(chosen: OKLab[], candidates: OKLab[]): number {
  let best = 0;
  let bestGap = -1;
  candidates.forEach((candidate, i) => {
    const gap = Math.min(...chosen.map((c) => distance(candidate, c)));
    if (gap > bestGap) {
      bestGap = gap;
      best = i;
    }
  });
  return best;
}

/** More inks than a palette can hold, so there is always an unused one */
const SPOT_INKS = [
  '#ff48b0',
  '#00838a',
  '#ffed00',
  '#0078bf',
  '#ff6c2f',
  '#00a95c',
  '#765ba7',
  '#f15060',
  '#141414',
  '#f7f3e8',
  '#ffb511',
  '#82d8d5',
  '#925f52',
  '#e3ed55',
  '#914e72',
  '#3d5588',
  '#88898a',
  '#407060',
  '#62a8e5',
  '#f7b5cb',
];

/** A print ink that stands apart from every color already in the palette */
export function suggestInk(colors: string[]): string {
  return SPOT_INKS[furthestFrom(colors.map(toLab), SPOT_INKS.map(toLab))]!;
}

/** Colors in their given order, without repeats */
export function uniqueColors(colors: string[]): string[] {
  return Array.from(new Set(colors.map((c) => c.toLowerCase())));
}

/**
 * Cuts a palette down to the colors that differ most from each other, so a long list that opens
 * with ten grays does not become a gray palette. Keeps the given order.
 */
export function pickDistinctColors(colors: string[], count: number): string[] {
  const unique = uniqueColors(colors);
  if (unique.length <= count) return unique;
  const labs = unique.map(toLab);
  const lums = unique.map((hex) => relativeLuminance(hexToRgb(hex)));
  const picked = new Set([lums.indexOf(Math.min(...lums))]);
  while (picked.size < count) {
    picked.add(furthestFrom(Array.from(picked, (i) => labs[i]!), labs));
  }
  return unique.filter((_, i) => picked.has(i));
}
