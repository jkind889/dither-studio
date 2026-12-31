import { ALGORITHMS } from './algorithms';
import { HALFTONE_SHAPES, type HalftoneSpotShape } from './algorithms/halftoneShapes';
import {
  appendItem,
  isCustomId,
  parseItems,
  removeCurrentItem,
  selectItem,
  type Book,
} from './book';
import { BUILTIN_PALETTES, hexToRgb, relativeLuminance } from './color';
import {
  MAX_GRADIENT_STOPS,
  MIN_GRADIENT_STOPS,
  sortStops,
  stopsFromInks,
  type GradientStop,
} from './gradientMap';
import { isInkList } from './palettes';
import { BUILTIN_PATTERNS, isPatternGrid } from './patterns';
import type { AlgorithmId, PatternGrid } from './types';

/**
 * Everything that makes up a style. Brightness, contrast and the like are left out: they correct
 * one picture, and would be wrong for the next.
 */
export interface LookSettings {
  algorithm: AlgorithmId;
  strength: number;
  serpentine: boolean;
  useOklab: boolean;
  mixInks: boolean;
  pixelScale: number;
  /** Light from the lightest ink, 0 to 1 */
  glow: number;
  inks: string[];
  /** Null when the gradient map is off */
  gradient: Pick<GradientStop, 'position' | 'hex'>[] | null;
  /** Null unless the engine is a painted pattern */
  pattern: PatternGrid | null;
  /** Null unless the engine is a halftone */
  halftone: { cellSize: number; angle: number; shape: HalftoneSpotShape } | null;
}

export interface Look {
  id: string;
  name: string;
  settings: LookSettings;
}

export type LookBook = Book<Look>;

/** Near-black rising to one glowing ink, with the pattern faint enough to leave dots in the dark */
function glowingLook(
  paletteId: string,
  strength: number,
  glow: number,
  patternId = 'diamond-8',
): Look {
  const { name, colors } = BUILTIN_PALETTES.find((p) => p.id === paletteId)!;
  const { size, cells } = BUILTIN_PATTERNS.find((p) => p.id === patternId)!;
  return {
    id: paletteId,
    name,
    settings: {
      algorithm: 'pattern',
      strength,
      serpentine: true,
      useOklab: true,
      mixInks: false,
      pixelScale: 3,
      glow,
      inks: colors,
      gradient: stopsFromInks(colors)!.map(({ position, hex }) => ({ position, hex })),
      pattern: { size, cells },
      halftone: null,
    },
  };
}

/** Each ink takes the nearest of the picture's own colors, on finer pixels for busy scenes */
function realColorLook(paletteId: string, strength: number, glow: number): Look {
  const look = glowingLook(paletteId, strength, glow);
  return { ...look, settings: { ...look.settings, gradient: null, pixelScale: 2 } };
}

export const BUILTIN_LOOKS: Look[] = [
  glowingLook('neon-bloom', 0.95, 1),
  glowingLook('dusk', 0.7, 0.6),
  glowingLook('ember', 0.55, 0.6),
  glowingLook('hearth', 0.5, 0.6),
  glowingLook('ice', 0.5, 0.6),
  glowingLook('aurora', 0.45, 0.6),
  glowingLook('lamplight', 0.4, 0.6),
  glowingLook('moonstone', 0.45, 0.6),
  glowingLook('cornflower', 0.5, 0.6, 'diamond-4'),
  glowingLook('orchid', 0.5, 0.6),
  realColorLook('rain', 0.45, 0.6),
];

export const DEFAULT_LOOK_BOOK: LookBook = { current: BUILTIN_LOOKS[0]!, custom: [] };

/** A look's inks from darkest to lightest. The last one is the one that glows. */
export function inksByLightness({ inks }: Pick<LookSettings, 'inks'>): string[] {
  const lightness = (hex: string) => relativeLuminance(hexToRgb(hex));
  return [...inks].sort((a, b) => lightness(a) - lightness(b));
}

export function selectLook(book: LookBook, id: string): LookBook {
  return selectItem(book, BUILTIN_LOOKS, id);
}

export function addLook(book: LookBook, settings: LookSettings): LookBook {
  return appendItem(book, { id: '', name: 'My look', settings });
}

/** Deletes the custom look in use. Built-in ones stay. */
export function removeCurrentLook(book: LookBook): LookBook {
  return removeCurrentItem(book, DEFAULT_LOOK_BOOK.current);
}

/** Text that is the same for settings that give the same picture */
function fingerprint({ inks, gradient, ...rest }: LookSettings): string {
  const stops = gradient && sortStops(gradient.map((s, i) => ({ ...s, id: String(i) })));
  return JSON.stringify([
    rest.algorithm,
    rest.strength,
    rest.serpentine,
    rest.useOklab,
    rest.mixInks,
    rest.pixelScale,
    rest.glow,
    inks.map((hex) => hex.toLowerCase()),
    stops && stops.map((s) => [s.position, s.hex.toLowerCase()]),
    rest.pattern && [rest.pattern.size, rest.pattern.cells],
    rest.halftone && [rest.halftone.cellSize, rest.halftone.angle, rest.halftone.shape],
  ]);
}

export function isSameLook(a: LookSettings, b: LookSettings): boolean {
  return fingerprint(a) === fingerprint(b);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isWithin = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && v >= min && v <= max;

function isStopList(value: unknown): value is LookSettings['gradient'] & object {
  return (
    Array.isArray(value) &&
    value.length >= MIN_GRADIENT_STOPS &&
    value.length <= MAX_GRADIENT_STOPS &&
    value.every(
      (s) =>
        isObject(s) &&
        isWithin(s.position, 0, 1) &&
        typeof s.hex === 'string' &&
        /^#[0-9a-f]{6}$/i.test(s.hex),
    )
  );
}

function readSettings(value: unknown): LookSettings | null {
  if (!isObject(value)) return null;
  const { strength, serpentine, useOklab, mixInks, pixelScale, glow, inks, gradient } = value;
  const algorithm = ALGORITHMS.find((a) => a.id === value.algorithm)?.id;
  if (
    !algorithm ||
    !isWithin(strength, 0, 2) ||
    typeof serpentine !== 'boolean' ||
    typeof useOklab !== 'boolean' ||
    typeof mixInks !== 'boolean' ||
    // Half is for large pages. Anywhere else it counts as 1.
    !(pixelScale === 0.5 || (isWithin(pixelScale, 1, 6) && Number.isInteger(pixelScale))) ||
    !isWithin(glow, 0, 1) ||
    !isInkList(inks) ||
    !(gradient === null || isStopList(gradient))
  ) {
    return null;
  }

  let pattern: LookSettings['pattern'] = null;
  if (algorithm === 'pattern') {
    if (!isPatternGrid(value.pattern)) return null;
    pattern = { size: value.pattern.size, cells: value.pattern.cells };
  }
  let halftone: LookSettings['halftone'] = null;
  if (algorithm === 'halftone') {
    const saved = value.halftone;
    if (!isObject(saved)) return null;
    const { cellSize, angle } = saved;
    const shape = HALFTONE_SHAPES.find((s) => s.id === saved.shape)?.id;
    if (!shape || !isWithin(cellSize, 2, 18) || !isWithin(angle, 0, 90)) return null;
    halftone = { cellSize, angle, shape };
  }
  return {
    algorithm,
    strength,
    serpentine,
    useOklab,
    mixInks,
    pixelScale,
    glow,
    inks,
    gradient,
    pattern,
    halftone,
  };
}

/** Reads looks saved with JSON.stringify, leaving out any that are damaged. */
export function parseCustomLooks(text: string | null): Look[] {
  return parseItems(text, ({ id, name, settings }) => {
    const read = readSettings(settings);
    return isCustomId(id) && typeof name === 'string' && read ? { id, name, settings: read } : null;
  });
}
