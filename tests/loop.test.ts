import { describe, expect, it } from 'vitest';
import { ALGORITHMS } from '../src/core/algorithms';
import { HALFTONE_SHAPES } from '../src/core/algorithms/halftoneShapes';
import { runDitherWithShape } from '../src/core/algorithms/shapedDither';
import { hexToRgb } from '../src/core/color';
import { applyGradientMap, DEFAULT_GRADIENT_STOPS } from '../src/core/gradientMap';
import {
  changedShare,
  LOOP_FRAME_COUNT,
  LOOP_MOTIONS,
  loopFrame,
  supportsMotion,
  type LoopMotion,
  type LoopScene,
} from '../src/core/loop';
import { generateSample } from '../src/core/samples';
import type { AlgorithmId, PixelBuffer } from '../src/core/types';
import { encodeLoopGif, encodeLoopGifAsync, enlarge } from '../src/core/worker/loopGif';

const toned = generateSample('rotunda-glow', 80, 60);
const MOTIONS = LOOP_MOTIONS.map((m) => m.id);

function scene(algorithm: AlgorithmId, motion: LoopMotion): LoopScene {
  return {
    toned,
    source: motion === 'gradient' ? applyGradientMap(toned, DEFAULT_GRADIENT_STOPS) : toned,
    gradientStops: DEFAULT_GRADIENT_STOPS,
    options: {
      algorithm,
      palette: ['#161822', '#00838a', '#ff48b0', '#f7f3e8'].map(hexToRgb),
      serpentine: true,
      strength: 1,
      halftoneCellSize: 6,
      halftoneAngle: 30,
      useOklab: true,
    },
  };
}

function render(
  algorithm: AlgorithmId,
  motion: LoopMotion,
  phase: number,
  shape?: (typeof HALFTONE_SHAPES)[number]['id'],
): PixelBuffer {
  const { source, options } = loopFrame(scene(algorithm, motion), motion, phase);
  return runDitherWithShape(source, options, shape).buffer;
}

function shimmer(algorithm: AlgorithmId, motion: LoopMotion): number {
  const frames = Array.from({ length: LOOP_FRAME_COUNT }, (_, i) =>
    render(algorithm, motion, i / LOOP_FRAME_COUNT),
  );
  const shares = frames.map((f, i) => changedShare(f, frames[(i + 1) % frames.length]!));
  return shares.reduce((a, b) => a + b) / shares.length;
}

describe('loopFrame', () => {
  const cases = MOTIONS.flatMap((motion) =>
    ALGORITHMS.filter((a) => supportsMotion(motion, a.id)).map((a) => [motion, a.id] as const),
  );

  it.each(cases)('%s with %s starts on the still and ends where it began', (motion, algorithm) => {
    const { source, options } = scene(algorithm, motion);
    const still = runDitherWithShape(source, options).buffer;
    expect(render(algorithm, motion, 0)).toEqual(still);
    // Rounding may tip a few pixels that sit exactly on a threshold.
    expect(changedShare(render(algorithm, motion, 1), still)).toBeLessThan(0.01);
    expect(changedShare(render(algorithm, motion, 0.6), still)).toBeGreaterThan(0.01);
  });

  it.each(HALFTONE_SHAPES.map((s) => s.id))('drifts %s halftone spots by one repeat', (shape) => {
    const still = render('halftone', 'drift', 0, shape);
    expect(changedShare(render('halftone', 'drift', 0.5, shape), still)).toBeGreaterThan(0.05);
    expect(changedShare(render('halftone', 'drift', 1, shape), still)).toBeLessThan(0.01);
  });

  it('only offers drift where there is a pattern to slide', () => {
    expect(ALGORITHMS.filter((a) => supportsMotion('drift', a.id)).map((a) => a.id)).toEqual([
      'bayer-8',
      'bayer-4',
      'bayer-2',
      'pattern',
      'halftone',
    ]);
  });

  it('moves the gradient without a jump anywhere, including the seam', () => {
    const at = (i: number) =>
      loopFrame(scene('bayer-8', 'gradient'), 'gradient', i / LOOP_FRAME_COUNT).source.data;
    let worst = 0;
    for (let i = 0; i < LOOP_FRAME_COUNT; i++) {
      const next = at(i + 1);
      at(i).forEach((v, p) => {
        worst = Math.max(worst, Math.abs(v - next[p]!));
      });
    }
    // The whole gradient spans over 200 levels per channel, and a cut would show nearly all of it.
    expect(worst).toBeLessThan(70);
  });

  it('shimmers more with error diffusion than with an ordered pattern', () => {
    expect(shimmer('floyd-steinberg', 'breathe')).toBeGreaterThan(2 * shimmer('bayer-8', 'breathe'));
  });
});

describe('loop GIF', () => {
  const frames = [0, 0.5].map((phase) => render('bayer-4', 'breathe', phase));

  it('enlarges pixels into crisp squares', () => {
    const data = new Uint8ClampedArray([1, 2, 3, 255, 9, 8, 7, 0]);
    const big = enlarge({ width: 2, height: 1, data }, 2);
    expect([big.width, big.height]).toEqual([4, 2]);
    const row = [1, 2, 3, 255, 1, 2, 3, 255, 9, 8, 7, 0, 9, 8, 7, 0];
    expect(Array.from(big.data)).toEqual([...row, ...row]);
  });

  it('writes an endless GIF at the enlarged size', () => {
    const bytes = encodeLoopGif({ frames, delayMs: 80, scale: 3 });
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    const text = String.fromCharCode(...bytes.subarray(0, 60));
    expect(text.startsWith('GIF89a')).toBe(true);
    expect([view.getUint16(6, true), view.getUint16(8, true)]).toEqual([240, 180]);
    expect(text).toContain('NETSCAPE2.0');
  });

  it('gives the same file without a worker', async () => {
    const request = { frames, delayMs: 80, scale: 2 };
    expect(await encodeLoopGifAsync(request)).toEqual(encodeLoopGif(request));
  });

  it('reports a failure', async () => {
    await expect(encodeLoopGifAsync({ frames: [], delayMs: 80, scale: 1 })).rejects.toThrow('frame');
  });
});
