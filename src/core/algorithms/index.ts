import type {
  AlgorithmId,
  AlgorithmMeta,
  DitherOptions,
  DitherResult,
  PixelBuffer,
  StippleResult,
} from '../types';
import { runBayerDither } from './bayer';
import { runBlueNoiseDither } from './blueNoise';
import { runErrorDiffusion } from './errorDiffusion';
import { runHalftoneDither } from './halftone';
import { runPatternDither } from './pattern';
import { runRiemersmaDither } from './riemersma';
import { runStippleDither } from './stipple';

/** Engines that can plan a mix of inks (`DitherOptions.mixInks`). The others ignore it. */
export function supportsInkMixing(algorithm: AlgorithmId): boolean {
  return algorithm === 'pattern' || algorithm.startsWith('bayer-');
}

export const ALGORITHMS: AlgorithmMeta[] = [
  {
    id: 'atkinson',
    name: 'Atkinson (Mac 1-Bit)',
    family: 'error-diffusion',
    summary: 'Bill Atkinson 6/8 diffusion — punchy highlights & crisp contrast.',
  },
  {
    id: 'floyd-steinberg',
    name: 'Floyd-Steinberg',
    family: 'error-diffusion',
    summary: 'Classic 4-tap full error diffusion with smooth tonal gradients.',
  },
  {
    id: 'stucki',
    name: 'Stucki',
    family: 'error-diffusion',
    summary: '12-tap wide kernel — sharper edges and finer grain than F-S.',
  },
  {
    id: 'jarvis-judice-ninke',
    name: 'Jarvis-Judice-Ninke',
    family: 'error-diffusion',
    summary: 'Wide 48-divisor print diffusion ideal for dense poster textures.',
  },
  {
    id: 'riemersma',
    name: 'Riemersma (Hilbert Curve)',
    family: 'error-diffusion',
    summary: 'Error carried along a space-filling curve — organic grain, no scanline worms.',
  },
  {
    id: 'blue-noise',
    name: 'Blue Noise (Void & Cluster)',
    family: 'ordered',
    summary: 'Organic, pattern-free threshold mask with zero directional worms.',
  },
  {
    id: 'bayer-8',
    name: 'Bayer 8×8',
    family: 'ordered',
    summary: '64-level ordered crosshatch matrix — crisp retro print grid.',
  },
  {
    id: 'bayer-4',
    name: 'Bayer 4×4',
    family: 'ordered',
    summary: '16-level iconic ordered bitmap texture.',
  },
  {
    id: 'bayer-2',
    name: 'Bayer 2×2',
    family: 'ordered',
    summary: 'Coarse 4-level graphic crosshatch.',
  },
  {
    id: 'pattern',
    name: 'Painted Pattern',
    family: 'ordered',
    summary: 'A repeating grid you paint yourself. Lighter squares light up first.',
  },
  {
    id: 'halftone',
    name: 'Clustered Halftone Screen',
    family: 'halftone',
    summary: 'Rotated circular print dots with tunable screen angle & cell size.',
  },
  {
    id: 'voronoi-stipple',
    name: 'Weighted Voronoi Stippling',
    family: 'stipple',
    summary: 'Relaxed ink dots gather in shadows and thin out in highlights.',
  },
];

export function runDither(
  source: PixelBuffer,
  options: DitherOptions,
): DitherResult {
  const t0 = performance.now();
  let result: { buffer: PixelBuffer; indices: Uint8Array; stipples?: StippleResult };

  switch (options.algorithm) {
    case 'bayer-2':
      result = runBayerDither(source, 2, options);
      break;
    case 'bayer-4':
      result = runBayerDither(source, 4, options);
      break;
    case 'bayer-8':
      result = runBayerDither(source, 8, options);
      break;
    case 'pattern':
      result = runPatternDither(source, options);
      break;
    case 'blue-noise':
      result = runBlueNoiseDither(source, options);
      break;
    case 'floyd-steinberg':
    case 'atkinson':
    case 'stucki':
    case 'jarvis-judice-ninke':
      result = runErrorDiffusion(source, options.algorithm, options);
      break;
    case 'riemersma':
      result = runRiemersmaDither(source, options);
      break;
    case 'halftone':
      result = runHalftoneDither(source, options);
      break;
    case 'voronoi-stipple':
      result = runStippleDither(source, options);
      break;
    default: {
      const exhaustive: never = options.algorithm;
      throw new Error(`Unknown algorithm: ${String(exhaustive)}`);
    }
  }

  return {
    buffer: result.buffer,
    indices: result.indices,
    palette: options.palette,
    durationMs: performance.now() - t0,
    ...(result.stipples ? { stipples: result.stipples } : {}),
  };
}

export function getAlgorithmMeta(id: AlgorithmId): AlgorithmMeta {
  return ALGORITHMS.find((a) => a.id === id) ?? ALGORITHMS[0]!;
}
