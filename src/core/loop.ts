import { applyGradientMap, type GradientStop } from './gradientMap';
import type { AlgorithmId, DitherOptions, PixelBuffer } from './types';

/**
 * Turns a still into a loop by rendering it many times with one setting in motion. Each motion
 * depends on the phase alone and is back where it began after one turn, so the last frame leads
 * into the first. Phase 0 is always the still itself.
 */
export type LoopMotion = 'breathe' | 'gradient' | 'drift';

export const LOOP_MOTIONS: { id: LoopMotion; name: string; summary: string }[] = [
  {
    id: 'breathe',
    name: 'Breathe',
    summary: 'Light slowly rises and falls. Shows which engines shimmer and which hold still.',
  },
  {
    id: 'gradient',
    name: 'Gradient flow',
    summary: 'The gradient map travels through the tones and back again.',
  },
  {
    id: 'drift',
    name: 'Pattern drift',
    summary: 'The dot pattern slides by exactly one repeat while the picture stays put.',
  },
];

export const LOOP_FRAME_COUNT = 24;

/** Brightness added at the lightest moment and taken away at the darkest, out of 255 */
const BREATHE_DEPTH = 40;

/** Only ordered engines have a repeating pattern to slide. */
export function supportsMotion(motion: LoopMotion, algorithm: AlgorithmId): boolean {
  return (
    motion !== 'drift' ||
    algorithm === 'halftone' ||
    algorithm === 'pattern' ||
    algorithm.startsWith('bayer-')
  );
}

function shiftBrightness(source: PixelBuffer, amount: number): PixelBuffer {
  const { width, height, data } = source;
  const out = new Uint8ClampedArray(data.length);
  for (let p = 0; p < data.length; p += 4) {
    out[p] = data[p]! + amount;
    out[p + 1] = data[p + 1]! + amount;
    out[p + 2] = data[p + 2]! + amount;
    out[p + 3] = data[p + 3]!;
  }
  return { width, height, data: out };
}

export interface LoopScene {
  /** What the still dithers */
  source: PixelBuffer;
  /** The adjusted picture before any gradient map */
  toned: PixelBuffer;
  options: DitherOptions;
  gradientStops: GradientStop[];
}

/** What to dither at one moment of the loop. `phase` runs from 0 to 1. */
export function loopFrame(
  { source, toned, options, gradientStops }: LoopScene,
  motion: LoopMotion,
  phase: number,
): { source: PixelBuffer; options: DitherOptions } {
  switch (motion) {
    case 'breathe':
      return {
        source: shiftBrightness(source, BREATHE_DEPTH * Math.sin(2 * Math.PI * phase)),
        options,
      };
    case 'gradient':
      return { source: applyGradientMap(toned, gradientStops, phase), options };
    case 'drift':
      return { source, options: { ...options, patternPhase: phase } };
  }
}

/** Share of pixels, 0..1, whose color differs between two frames of the same size */
export function changedShare(a: PixelBuffer, b: PixelBuffer): number {
  let changed = 0;
  for (let p = 0; p < a.data.length; p += 4) {
    if (
      a.data[p] !== b.data[p] ||
      a.data[p + 1] !== b.data[p + 1] ||
      a.data[p + 2] !== b.data[p + 2]
    ) {
      changed++;
    }
  }
  return changed / (a.data.length / 4);
}
