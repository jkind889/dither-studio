import { hexToRgb } from '../core/color';
import {
  enlargeMask,
  invertMask,
  latticeMask,
  layoutWords,
  type LatticeSettings,
  type StencilMask,
  type StencilShape,
  type WordSettings,
} from '../core/stencil';

export const STENCIL_FONTS = [
  { id: 'poster', name: 'Poster', css: 'Impact, "Arial Narrow", sans-serif', weight: 400 },
  { id: 'grotesk', name: 'Grotesk', css: '"Arial Black", Arial, sans-serif', weight: 900 },
  { id: 'serif', name: 'Serif', css: 'Georgia, "Times New Roman", serif', weight: 400 },
  { id: 'serif-bold', name: 'Serif Bold', css: 'Georgia, "Times New Roman", serif', weight: 700 },
  { id: 'mono', name: 'Typewriter', css: '"Courier New", Courier, monospace', weight: 700 },
] as const;

export type StencilFontId = (typeof STENCIL_FONTS)[number]['id'];

export interface StencilSettings {
  /** Null when no stencil is used */
  shape: StencilShape | null;
  font: StencilFontId;
  words: WordSettings;
  lattice: LatticeSettings;
  invert: boolean;
  /** Palette index around the stencil, or null for the lightest ink */
  paper: number | null;
}

/** Letters are measured at this size and then scaled into place. */
const FONT_PX = 200;

function wordMask(
  width: number,
  height: number,
  settings: WordSettings,
  fontId: StencilFontId,
): StencilMask | null {
  const lines = settings.text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;
  const { chunk } = settings;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width / chunk);
  canvas.height = Math.ceil(height / chunk);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const { css, weight } = STENCIL_FONTS.find((f) => f.id === fontId)!;
  ctx.font = `${weight} ${FONT_PX}px ${css}`;
  const boxes = lines.map((line) => {
    const m = ctx.measureText(line);
    return {
      left: -m.actualBoundingBoxLeft,
      right: m.actualBoundingBoxRight,
      ascent: m.actualBoundingBoxAscent,
      descent: m.actualBoundingBoxDescent,
    };
  });
  // Measured in chunks, so the lettering keeps its size and place whatever the chunk.
  layoutWords(boxes, width / chunk, height / chunk, settings).forEach((transform, i) => {
    ctx.setTransform(...transform);
    ctx.fillText(lines[i]!, 0, 0);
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
