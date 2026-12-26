import type { PixelBuffer, RGB } from './types';

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'soft-light'
  | 'darken'
  | 'lighten'
  | 'difference';

export const BLEND_MODES: { id: BlendMode; name: string }[] = [
  { id: 'normal', name: 'Normal' },
  { id: 'multiply', name: 'Multiply' },
  { id: 'screen', name: 'Screen' },
  { id: 'overlay', name: 'Overlay' },
  { id: 'soft-light', name: 'Soft Light' },
  { id: 'darken', name: 'Darken' },
  { id: 'lighten', name: 'Lighten' },
  { id: 'difference', name: 'Difference' },
];

/** What a layer shows. The stack always holds exactly one 'dither' layer. */
export type LayerKind = 'dither' | 'photo' | 'gradient' | 'color';

export interface StudioLayer {
  id: string;
  kind: LayerKind;
  visible: boolean;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  /** Fill of a 'color' layer */
  hex: string;
}

export const MAX_LAYERS = 8;

/** Bottom layer first, like every layer list in this module */
export const DEFAULT_LAYERS: StudioLayer[] = [
  { id: 'dither', kind: 'dither', visible: true, opacity: 1, blend: 'normal', hex: '#000000' },
];

/** Moves a layer up (+1) or down (-1) the stack. Moves past either end change nothing. */
export function moveLayer(layers: StudioLayer[], id: string, by: 1 | -1): StudioLayer[] {
  const from = layers.findIndex((l) => l.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= layers.length) return layers;
  const next = [...layers];
  next[from] = layers[to]!;
  next[to] = layers[from]!;
  return next;
}

export function createSolidBuffer(width: number, height: number, { r, g, b }: RGB): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < data.length; p += 4) {
    data[p] = r;
    data[p + 1] = g;
    data[p + 2] = b;
    data[p + 3] = 255;
  }
  return { width, height, data };
}

/** W3C Compositing blend functions: `b` is the backdrop, `s` the layer above it, both 0..1. */
function blendChannel(mode: BlendMode, b: number, s: number): number {
  switch (mode) {
    case 'normal':
      return s;
    case 'multiply':
      return b * s;
    case 'screen':
      return b + s - b * s;
    case 'overlay':
      return b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
    case 'soft-light': {
      if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
      const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
      return b + (2 * s - 1) * (d - b);
    }
    case 'darken':
      return Math.min(b, s);
    case 'lighten':
      return Math.max(b, s);
    case 'difference':
      return Math.abs(b - s);
  }
}

const BLEND_LUTS = new Map<BlendMode, Uint8Array>();

/** Every backdrop/layer byte pair, indexed by `(backdrop << 8) | layer`. */
function getBlendLut(mode: BlendMode): Uint8Array {
  let lut = BLEND_LUTS.get(mode);
  if (!lut) {
    lut = new Uint8Array(65536);
    for (let b = 0; b < 256; b++) {
      for (let s = 0; s < 256; s++) {
        lut[(b << 8) | s] = Math.round(blendChannel(mode, b / 255, s / 255) * 255);
      }
    }
    BLEND_LUTS.set(mode, lut);
  }
  return lut;
}

export interface CompositeLayer {
  buffer: PixelBuffer;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
}

/**
 * Flattens same-size layers, bottom first, over a transparent canvas. A lone opaque-setting layer
 * is returned as is, without a copy.
 */
export function compositeLayers(
  width: number,
  height: number,
  layers: CompositeLayer[],
): PixelBuffer {
  const shown = layers.filter((l) => l.visible && l.opacity > 0);
  for (const { buffer } of shown) {
    if (buffer.width !== width || buffer.height !== height) {
      throw new RangeError(
        `Layer is ${buffer.width}×${buffer.height}, expected ${width}×${height}`,
      );
    }
  }
  // Nothing lies beneath the bottom layer, so its blend mode has no effect.
  if (shown.length === 1 && shown[0]!.opacity >= 1) return shown[0]!.buffer;

  const out = new Uint8ClampedArray(width * height * 4);
  for (const { buffer, opacity, blend } of shown) {
    const src = buffer.data;
    const lut = getBlendLut(blend);
    const strength = Math.min(1, opacity) / 255;
    for (let p = 0; p < out.length; p += 4) {
      const as = src[p + 3]! * strength;
      if (as === 0) continue;
      const ab = out[p + 3]! / 255;
      const alpha = as + ab - as * ab;
      const wBlend = (as * ab) / alpha;
      const wLayer = (as * (1 - ab)) / alpha;
      const wBack = ((1 - as) * ab) / alpha;
      for (let c = p; c < p + 3; c++) {
        const s = src[c]!;
        const b = out[c]!;
        out[c] = wLayer * s + wBlend * lut[(b << 8) | s]! + wBack * b;
      }
      out[p + 3] = alpha * 255;
    }
  }
  return { width, height, data: out };
}
