import {
  BUILTIN_PALETTES,
  hexToRgb,
  MAX_INKS,
  MIN_INKS,
  relativeLuminance,
  rgbToOklab,
} from './color';
import type { OKLab, Palette } from './types';

/**
 * The person's own palettes beside the built-in ones. Replacing the palette in use only selects
 * another one, so their colors are never overwritten.
 */
export interface PaletteBook {
  current: Palette;
  /** Oldest first */
  custom: Palette[];
}

export const DEFAULT_PALETTE_BOOK: PaletteBook = { current: BUILTIN_PALETTES[0]!, custom: [] };

function uniqueName(name: string, custom: Palette[]): string {
  const taken = new Set(custom.map((p) => p.name));
  let unique = name;
  for (let n = 2; taken.has(unique); n++) unique = `${name} ${n}`;
  return unique;
}

const CUSTOM_ID = /^custom-(\d+)$/;

function append(book: PaletteBook, name: string, colors: string[]): PaletteBook {
  const lastId = Math.max(0, ...book.custom.map((p) => Number(CUSTOM_ID.exec(p.id)?.[1])));
  const palette: Palette = {
    id: `custom-${lastId + 1}`,
    name: uniqueName(name, book.custom),
    colors,
  };
  return { current: palette, custom: [...book.custom, palette] };
}

/** Switches to a built-in or custom palette. An unknown id changes nothing. */
export function selectPalette(book: PaletteBook, id: string): PaletteBook {
  const found = [...BUILTIN_PALETTES, ...book.custom].find((p) => p.id === id);
  return found ? { ...book, current: found } : book;
}

/** Switches to these colors, kept as a new custom palette unless one already has them. */
export function addPalette(book: PaletteBook, name: string, colors: string[]): PaletteBook {
  const key = colors.join().toLowerCase();
  const same = [...BUILTIN_PALETTES, ...book.custom].find(
    (p) => p.colors.join().toLowerCase() === key,
  );
  return same ? { ...book, current: same } : append(book, name, colors);
}

/** Changes the palette in use. A built-in one is copied first, and stays as it was. */
export function editPalette(
  book: PaletteBook,
  edit: (colors: string[]) => string[],
): PaletteBook {
  const { current, custom } = book;
  const colors = edit(current.colors);
  if (!custom.includes(current)) return append(book, `${current.name} (edited)`, colors);
  const next = { ...current, colors };
  return { current: next, custom: custom.map((p) => (p === current ? next : p)) };
}

/** Renames the custom palette in use. Built-in ones, and blank names, change nothing. */
export function renameCurrentPalette(book: PaletteBook, name: string): PaletteBook {
  const { current, custom } = book;
  const trimmed = name.trim();
  if (!custom.includes(current) || trimmed === '' || trimmed === current.name) return book;
  const others = custom.filter((p) => p !== current);
  const next = { ...current, name: uniqueName(trimmed, others) };
  return { current: next, custom: custom.map((p) => (p === current ? next : p)) };
}

/** Deletes the custom palette in use and switches to a neighbour. Built-in ones stay. */
export function removeCurrentPalette(book: PaletteBook): PaletteBook {
  const at = book.custom.indexOf(book.current);
  if (at < 0) return book;
  const custom = book.custom.filter((_, i) => i !== at);
  const current = custom[Math.min(at, custom.length - 1)] ?? DEFAULT_PALETTE_BOOK.current;
  return { current, custom };
}

/** Text to keep between visits. Read it back with `parseCustomPalettes`. */
export function serializeCustomPalettes(custom: Palette[]): string {
  return JSON.stringify(custom.map(({ id, name, colors }) => ({ id, name, colors })));
}

function isSavedPalette(value: unknown): value is Palette {
  if (typeof value !== 'object' || value === null) return false;
  const { id, name, colors } = value as Record<string, unknown>;
  return (
    typeof id === 'string' &&
    CUSTOM_ID.test(id) &&
    typeof name === 'string' &&
    Array.isArray(colors) &&
    colors.length >= MIN_INKS &&
    colors.length <= MAX_INKS &&
    colors.every((c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c))
  );
}

/** Reads saved palettes, leaving out any that are damaged. */
export function parseCustomPalettes(text: string | null): Palette[] {
  let saved: unknown;
  try {
    saved = JSON.parse(text ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(saved)) return [];
  const byId = new Map<string, Palette>();
  for (const p of saved.filter(isSavedPalette)) {
    if (!byId.has(p.id)) byId.set(p.id, { id: p.id, name: p.name, colors: p.colors });
  }
  return [...byId.values()];
}

/**
 * Takes over the palettes another tab saved. The palette in use stays selected, and is kept even
 * if the other tab deleted it.
 */
export function adoptCustomPalettes(book: PaletteBook, custom: Palette[]): PaletteBook {
  if (!book.custom.includes(book.current)) return { ...book, custom };
  const current = custom.find((p) => p.id === book.current.id);
  return current
    ? { current, custom }
    : { current: book.current, custom: [...custom, book.current] };
}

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
