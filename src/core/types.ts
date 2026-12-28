export interface RGB {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
}

export interface OKLab {
  L: number; // 0..1
  a: number;
  b: number;
}

export interface Palette {
  id: string;
  name: string;
  colors: string[]; // hex strings e.g. "#111111"
  description?: string;
}

export interface PixelBuffer {
  width: number;
  height: number;
  /** RGBA byte array of length width * height * 4 */
  data: Uint8ClampedArray;
}

export interface StipplePoint {
  x: number;
  y: number;
  radius: number;
}

export interface StippleResult {
  width: number;
  height: number;
  points: StipplePoint[];
}

export interface DitherResult {
  buffer: PixelBuffer;
  /** Palette index per pixel (width * height), useful for SVG/indexed export */
  indices: Uint8Array;
  palette: RGB[];
  durationMs: number;
  /** Vector stipple circles populated when algorithm is 'voronoi-stipple' */
  stipples?: StippleResult;
}

export type AlgorithmId =
  | 'bayer-2'
  | 'bayer-4'
  | 'bayer-8'
  | 'pattern'
  | 'blue-noise'
  | 'floyd-steinberg'
  | 'atkinson'
  | 'stucki'
  | 'jarvis-judice-ninke'
  | 'riemersma'
  | 'halftone'
  | 'voronoi-stipple';

/** A square of tones that repeats across the picture. Lighter cells light up first. */
export interface PatternGrid {
  size: 4 | 8;
  /** size * size whole numbers from 0 (last to light up) to 63 (first), row by row */
  cells: number[];
}

export interface PreprocessOptions {
  /** Pixel downscale factor (1 = native, 2 = 2x2 blocky pixels, etc.) */
  pixelScale: number;
  /** Brightness shift (-100..100) */
  brightness: number;
  /** Contrast shift (-100..100) */
  contrast: number;
  /** Gamma correction (0.3..3.0, default 1.0) */
  gamma: number;
  /** Pre-convert input to perceptual luminance before dithering */
  grayscale: boolean;
}

export interface DitherOptions {
  algorithm: AlgorithmId;
  palette: RGB[];
  /** Error diffusion serpentine scan (reduces directional worms) */
  serpentine: boolean;
  /** Dither spread / threshold strength (0..2, default 1.0) */
  strength: number;
  /** Halftone cell size in pixels (for halftone mode) */
  halftoneCellSize: number;
  /** Halftone screen angle in degrees */
  halftoneAngle: number;
  /** Use OKLab perceptual matching instead of Euclidean sRGB */
  useOklab: boolean;
  /**
   * How far Bayer, painted and halftone patterns have slid, in repeats of the pattern (default 0). Whole
   * numbers look the same as 0. Only the CPU engines read it.
   */
  patternPhase?: number;
  /** What the 'pattern' engine repeats. A diagonal if left out. */
  pattern?: PatternGrid;
  /**
   * Bayer and painted patterns plan a mix of inks for each color instead of taking the ink nearest
   * to a lighter or darker version of it. Off if left out. Only the CPU engines can do it.
   */
  mixInks?: boolean;
}

export interface RisoInkLayer {
  id: string;
  name: string;
  hex: string;
  angle: number;
  cellSize: number;
  offsetX: number;
  offsetY: number;
  /** Target channel extraction strategy */
  channel: 'cyan' | 'magenta' | 'yellow' | 'black' | 'luminance';
  gain: number;
}

export interface RisoConfig {
  paperHex: string;
  layers: RisoInkLayer[];
}

export interface AlgorithmMeta {
  id: AlgorithmId;
  name: string;
  family: 'ordered' | 'error-diffusion' | 'halftone' | 'stipple';
  summary: string;
}
