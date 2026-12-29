import { hexToRgb } from '../core/color';
import {
  enlargeMask,
  invertMask,
  latticeMask,
  type LatticeSettings,
  type StencilMask,
  type StencilShape,
} from '../core/stencil';
import { FONT_PX, layoutWords, splitLines, type WordSettings } from '../core/lettering';

export interface StencilFont {
  id: string;
  name: string;
  css: string;
  weight: number;
  /** PostScript name of the chosen style, for installed fonts */
  style?: string;
}

export const STENCIL_FONTS: [StencilFont, ...StencilFont[]] = [
  { id: 'poster', name: 'Poster', css: 'Impact, "Arial Narrow", sans-serif', weight: 400 },
  { id: 'grotesk', name: 'Grotesk', css: '"Arial Black", Arial, sans-serif', weight: 900 },
  { id: 'serif', name: 'Serif', css: 'Georgia, "Times New Roman", serif', weight: 400 },
  { id: 'serif-bold', name: 'Serif Bold', css: 'Georgia, "Times New Roman", serif', weight: 700 },
  { id: 'mono', name: 'Typewriter', css: '"Courier New", Courier, monospace', weight: 700 },
];

export interface StencilSettings {
  /** Null when no stencil is used */
  shape: StencilShape | null;
  font: StencilFont;
  words: WordSettings;
  lattice: LatticeSettings;
  invert: boolean;
  /** Palette index around the stencil, or null for the lightest ink */
  paper: number | null;
}

/** Not every browser can space the letters of a line apart. */
export const canSpaceLetters = () => 'letterSpacing' in CanvasRenderingContext2D.prototype;

/** Splits into letters as people see them, so accents and emoji stay whole. */
const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function wordMask(
  width: number,
  height: number,
  settings: WordSettings,
  { css, weight }: StencilFont,
): StencilMask | null {
  const lines = splitLines(settings.text);
  if (lines.length === 0) return null;
  const { chunk, direction, letterSpacing } = settings;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width / chunk);
  canvas.height = Math.ceil(height / chunk);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.font = `${weight} ${FONT_PX}px ${css}`;
  const stacked = direction === 'stacked';
  if (!stacked && canSpaceLetters()) ctx.letterSpacing = `${letterSpacing * FONT_PX}px`;
  const runs = lines.map(({ text }) =>
    stacked ? Array.from(letters.segment(text), (s) => s.segment) : [text],
  );
  const measured = lines.map(({ indent }, i) => ({
    indent,
    boxes: runs[i]!.map((run) => {
      const m = ctx.measureText(run);
      return {
        left: -m.actualBoundingBoxLeft,
        right: m.actualBoundingBoxRight,
        ascent: m.actualBoundingBoxAscent,
        descent: m.actualBoundingBoxDescent,
      };
    }),
  }));
  // Measured in chunks, so the lettering keeps its size and place whatever the chunk.
  layoutWords(measured, width / chunk, height / chunk, settings).forEach((line, i) => {
    line.forEach((transform, j) => {
      ctx.setTransform(...transform);
      ctx.fillText(runs[i]![j]!, 0, 0);
    });
  });

  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const small = new Uint8Array(canvas.width * canvas.height);
  for (let i = 0; i < small.length; i++) small[i] = data[i * 4 + 3]! > 127 ? 1 : 0;
  return enlargeMask(
    { width: canvas.width, height: canvas.height, data: small },
    chunk,
    width,
    height,
  );
}

/** Draws the stencil at the picture's size. Null means the whole picture is printed. */
export function buildStencilMask(
  { shape, font, words, lattice, invert }: Omit<StencilSettings, 'paper'>,
  width: number,
  height: number,
): StencilMask | null {
  if (!shape) return null;
  const mask =
    shape === 'words'
      ? wordMask(width, height, words, font)
      : latticeMask(width, height, lattice);
  return mask && invert ? invertMask(mask) : mask;
}

/** Paper with the stencil cut out of it, to lay over video frames */
export function paperCutout(mask: StencilMask, paperHex: string): HTMLCanvasElement {
  const { width, height, data } = mask;
  const { r, g, b } = hexToRgb(paperHex);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 0) pixels.set([r, g, b, 255], i * 4);
  }
  canvas.getContext('2d')?.putImageData(new ImageData(pixels, width, height), 0, 0);
  return canvas;
}
