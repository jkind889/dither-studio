import type { DitherOptions, DitherResult, PixelBuffer } from '../types';
import { runShapedHalftoneDither, type HalftoneSpotShape } from './halftoneShapes';
import { runDither } from './index';

/** `runDither`, with a choice of spot shape for the halftone engine. Others ignore the shape. */
export function runDitherWithShape(
  source: PixelBuffer,
  options: DitherOptions,
  halftoneShape: HalftoneSpotShape = 'circle',
): DitherResult {
  if (options.algorithm === 'halftone' && halftoneShape !== 'circle') {
    const t0 = performance.now();
    const res = runShapedHalftoneDither(source, options, halftoneShape);
    return {
      buffer: res.buffer,
      indices: res.indices,
      palette: options.palette,
      durationMs: performance.now() - t0,
    };
  }
  return runDither(source, options);
}
