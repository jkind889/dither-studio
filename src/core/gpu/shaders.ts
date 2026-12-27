import { generateBayerMatrix } from '../algorithms/bayer';
import { generateBlueNoiseTile } from '../algorithms/blueNoise';
import { hexToRgb, MAX_INKS, relativeLuminance, rgbToOklab } from '../color';
import type {
  AlgorithmId,
  DitherOptions,
  PixelBuffer,
  PreprocessOptions,
  RGB,
  RisoConfig,
  RisoInkLayer,
} from '../types';

/** Fixed uniform-array sizes shared by the GLSL sources and the packers. */
export const MAX_PALETTE_COLORS = MAX_INKS;
export const MAX_RISO_LAYERS = 8;

const BAYER_SPREAD = 0.55;
const BLUE_NOISE_SPREAD = 0.65;
const BLUE_NOISE_TILE_SIZE = 32;

/**
 * Nudge that makes exact .5 ties (common after box averaging) round up like
 * `Math.round`, even when 32-bit GPU arithmetic lands a hair below them.
 */
const ROUND_BIAS = 1e-4;

/**
 * Screen thresholds this close to 1 become exactly 1. Solid ink (coverage 1) ties
 * with them at cell corners, and 32-bit error would otherwise decide the tie.
 */
const SPOT_SNAP = 1e-4;

export const DITHER_MODE = { ordered: 0, halftone: 1 } as const;

export type GpuAlgorithmId = 'bayer-2' | 'bayer-4' | 'bayer-8' | 'blue-noise' | 'halftone';
export type ThresholdAlgorithmId = Exclude<GpuAlgorithmId, 'halftone'>;

export const THRESHOLD_ALGORITHMS: readonly ThresholdAlgorithmId[] = [
  'bayer-2',
  'bayer-4',
  'bayer-8',
  'blue-noise',
];

/** True when every pixel can be computed independently, i.e. in a fragment shader. */
export function supportsGpuAlgorithm(algorithm: AlgorithmId): algorithm is GpuAlgorithmId {
  switch (algorithm) {
    case 'bayer-2':
    case 'bayer-4':
    case 'bayer-8':
    case 'blue-noise':
    case 'halftone':
      return true;
    case 'pattern':
    case 'atkinson':
    case 'floyd-steinberg':
    case 'stucki':
    case 'jarvis-judice-ninke':
    case 'riemersma':
    case 'voronoi-stipple':
      return false;
    default: {
      const exhaustive: never = algorithm;
      void exhaustive;
      return false;
    }
  }
}

// ---------------------------------------------------------------------------
// GLSL sources
// ---------------------------------------------------------------------------

const PREPROCESS_UNIFORMS = [
  'uSource',
  'uSourceSize',
  'uOutputSize',
  'uApplyPreprocess',
  'uPixelScale',
  'uBrightness',
  'uContrast',
  'uGamma',
  'uGrayscale',
] as const;

export const DITHER_UNIFORMS = [
  ...PREPROCESS_UNIFORMS,
  'uMode',
  'uThresholdTex',
  'uTileSize',
  'uIsBlueNoise',
  'uStrength',
  'uUseOklab',
  'uPaletteRgb',
  'uPaletteLab',
  'uPaletteCount',
  'uHalftoneCellSize',
  'uHalftoneAngle',
] as const;

export const RISOGRAPH_UNIFORMS = [
  ...PREPROCESS_UNIFORMS,
  'uPaperRgb',
  'uLayerCount',
  'uLayerInkRgb',
  'uLayerScreen',
  'uLayerOffset',
  'uLayerChannel',
] as const;

/**
 * Attribute-less full-screen triangle. `vUv` has its origin at the TOP-left so
 * fragment coordinates line up with top-down image rows and `PixelBuffer`s.
 */
export const FULLSCREEN_VERTEX_SHADER = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = vec2(corner.x, 1.0 - corner.y);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** Shared by both programs: source sampling, tone controls, halftone screen. */
const GLSL_COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSource;
uniform ivec2 uSourceSize;
uniform ivec2 uOutputSize;
uniform bool uApplyPreprocess;
uniform int uPixelScale;
uniform float uBrightness;
uniform float uContrast;
uniform float uGamma;
uniform bool uGrayscale;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec4 roundByte(vec4 v) {
  return floor(clamp(v, 0.0, 255.0) + 0.5 + ${ROUND_BIAS.toFixed(5)});
}

// Area-averaged, tone-adjusted source color of one output pixel, as 0..255 bytes.
vec4 sampleSource(ivec2 px) {
  int scale = uApplyPreprocess ? max(1, uPixelScale) : 1;
  ivec2 lo;
  ivec2 hi;
  if (uOutputSize == max(ivec2(1), uSourceSize / scale)) {
    // Same integer box filter (and dropped remainder edge) as preprocessBuffer.
    lo = px * scale;
    hi = min(lo + scale, uSourceSize);
  } else {
    // Output is some other size: average the source texels this pixel covers.
    lo = (px * uSourceSize) / uOutputSize;
    hi = ((px + 1) * uSourceSize + uOutputSize - 1) / uOutputSize;
  }

  vec4 sum = vec4(0.0);
  for (int y = lo.y; y < hi.y; y++) {
    for (int x = lo.x; x < hi.x; x++) {
      sum += floor(texelFetch(uSource, ivec2(x, y), 0) * 255.0 + 0.5);
    }
  }
  vec4 c = sum / float((hi.x - lo.x) * (hi.y - lo.y));

  if (uApplyPreprocess) {
    float contrastFactor = (259.0 * (uContrast + 255.0)) / (255.0 * (259.0 - uContrast));
    vec3 rgb = clamp(contrastFactor * (c.rgb + uBrightness - 128.0) + 128.0, 0.0, 255.0);
    if (uGamma != 1.0) {
      rgb = pow(rgb / 255.0, vec3(1.0 / max(0.1, uGamma))) * 255.0;
    }
    if (uGrayscale) {
      rgb = vec3(dot(rgb, LUMA));
    }
    c.rgb = rgb;
  }
  return roundByte(c);
}

// Rotated circular dot distance in [0, 1]. rot = (cos, sin), computed on the CPU
// because GLSL sin/cos may be too imprecise to stay locked across a wide image.
float halftoneSpotThreshold(vec2 p, float cellSize, vec2 rot) {
  vec2 r = vec2(p.x * rot.x - p.y * rot.y, p.x * rot.y + p.y * rot.x);
  vec2 c = fract(r / cellSize) * 2.0 - 1.0;
  float dist = sqrt(dot(c, c) * 0.5);
  return dist > 1.0 - ${SPOT_SNAP.toFixed(5)} ? 1.0 : dist;
}
`;

export const DITHER_FRAGMENT_SHADER = `${GLSL_COMMON}
uniform int uMode;
uniform sampler2D uThresholdTex;
uniform int uTileSize;
uniform bool uIsBlueNoise;
uniform float uStrength;
uniform bool uUseOklab;
uniform vec3 uPaletteRgb[${MAX_PALETTE_COLORS}]; // 0..255; sorted dark->light in halftone mode
uniform vec3 uPaletteLab[${MAX_PALETTE_COLORS}];
uniform int uPaletteCount;
uniform float uHalftoneCellSize;
uniform vec2 uHalftoneAngle; // (cos, sin)

vec3 rgbToOklab(vec3 rgb255) {
  vec3 c = rgb255 / 255.0;
  vec3 lin = mix(
    pow((c + 0.055) / 1.055, vec3(2.4)),
    c / 12.92,
    vec3(lessThanEqual(c, vec3(0.04045)))
  );
  vec3 lms = vec3(
    dot(lin, vec3(0.4122214708, 0.5363325363, 0.0514459929)),
    dot(lin, vec3(0.2119034982, 0.6806995451, 0.1073969566)),
    dot(lin, vec3(0.0883024619, 0.2817188376, 0.6299787005))
  );
  lms = pow(max(lms, 0.0), vec3(1.0 / 3.0));
  return vec3(
    dot(lms, vec3(0.2104542553, 0.793617785, -0.0040720468)),
    dot(lms, vec3(1.9779984951, -2.428592205, 0.4505937099)),
    dot(lms, vec3(0.0259040371, 0.7827717662, -0.808675766))
  );
}

int nearestPaletteIndex(vec3 rgb255) {
  vec3 target = clamp(rgb255, 0.0, 255.0);
  if (uUseOklab) target = rgbToOklab(target);
  int best = 0;
  float bestDist = 1e20;
  for (int i = 0; i < uPaletteCount; i++) {
    vec3 d = target - (uUseOklab ? uPaletteLab[i] : uPaletteRgb[i]);
    float dist = dot(d, d);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

int orderedIndex(ivec2 px, vec3 rgb255) {
  float spread = 255.0 * (uIsBlueNoise ? ${BLUE_NOISE_SPREAD} : ${BAYER_SPREAD}) * uStrength;
  // World-locked: indexed by output pixel only, never by image content or time.
  float threshold = texelFetch(uThresholdTex, ivec2(px.x % uTileSize, px.y % uTileSize), 0).r;
  float offset = threshold * spread;
  return nearestPaletteIndex(rgb255 + offset);
}

int halftoneIndex(ivec2 px, vec3 rgb255) {
  float lum = dot(rgb255, LUMA) / 255.0;
  if (lum >= 1.0) return max(0, uPaletteCount - 1);
  float threshold = halftoneSpotThreshold(vec2(px), max(2.0, uHalftoneCellSize), uHalftoneAngle);
  int levels = max(1, uPaletteCount - 1);
  float scaled = lum * float(levels);
  int base = min(levels - 1, int(floor(scaled)));
  float frac = scaled - float(base);
  int pick = frac > 1.0 - threshold * uStrength ? base + 1 : base;
  return min(pick, uPaletteCount - 1);
}

void main() {
  ivec2 px = ivec2(vUv * vec2(uOutputSize));
  vec4 src = sampleSource(px);
  int index = uMode == ${DITHER_MODE.halftone} ? halftoneIndex(px, src.rgb) : orderedIndex(px, src.rgb);
  fragColor = vec4(uPaletteRgb[index], src.a) / 255.0;
}
`;

/** Channel codes used by `uLayerChannel` in `RISOGRAPH_FRAGMENT_SHADER`. */
export const RISO_CHANNEL_MAP: Readonly<Record<RisoInkLayer['channel'], number>> = {
  cyan: 0,
  magenta: 1,
  yellow: 2,
  black: 3,
  luminance: 4,
};

export const RISOGRAPH_FRAGMENT_SHADER = `${GLSL_COMMON}
uniform vec3 uPaperRgb; // 0..1
uniform int uLayerCount;
uniform vec3 uLayerInkRgb[${MAX_RISO_LAYERS}]; // 0..1
uniform vec4 uLayerScreen[${MAX_RISO_LAYERS}]; // (cellSize, cos, sin, gain)
uniform vec2 uLayerOffset[${MAX_RISO_LAYERS}];
uniform int uLayerChannel[${MAX_RISO_LAYERS}];

// Same ratios as the CPU version, but subtracting whole byte values, which is exact
// in 32-bit math. A color with none of this ink must give exactly 0: any residue
// would print stray dots wherever the screen threshold is 0.
float extractInkCoverage(vec3 rgb255, int channel) {
  float peak = max(rgb255.r, max(rgb255.g, rgb255.b));
  float denom = max(0.0255, peak);
  if (channel == ${RISO_CHANNEL_MAP.cyan}) return (peak - rgb255.r) / denom;
  if (channel == ${RISO_CHANNEL_MAP.magenta}) return (peak - rgb255.g) / denom;
  if (channel == ${RISO_CHANNEL_MAP.yellow}) return (peak - rgb255.b) / denom;
  if (channel == ${RISO_CHANNEL_MAP.black}) return (255.0 - peak) / 255.0;
  return dot(255.0 - rgb255, LUMA) / 255.0;
}

void main() {
  ivec2 px = ivec2(vUv * vec2(uOutputSize));
  vec3 acc = uPaperRgb;
  for (int i = 0; i < uLayerCount; i++) {
    vec4 screen = uLayerScreen[i];
    ivec2 at = clamp(
      ivec2(floor(vec2(px) - uLayerOffset[i] + 0.5)),
      ivec2(0),
      uOutputSize - 1
    );
    float coverage = clamp(
      extractInkCoverage(sampleSource(at).rgb, uLayerChannel[i]) * screen.w,
      0.0,
      1.0
    );
    float threshold = halftoneSpotThreshold(vec2(px), max(2.0, screen.x), screen.yz);
    if (coverage > threshold) {
      acc *= 0.12 + 0.88 * uLayerInkRgb[i];
    }
  }
  // Round here: hardware float-to-byte conversion is allowed to be off by one.
  fragColor = vec4(floor(clamp(acc, 0.0, 1.0) * 255.0 + 0.5) / 255.0, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Uniform packing. Each packer accepts a previous result to refill, so a render
// loop with unchanged colors allocates nothing per frame.
// ---------------------------------------------------------------------------

export interface PaletteUniforms {
  count: number;
  /** vec3[8], 0..255 */
  rgb: Float32Array;
  /** vec3[8], OKLab of the matching `rgb` entry */
  lab: Float32Array;
  /** Original palette index of each packed entry */
  order: Uint8Array;
  sorted: boolean;
}

export function createPaletteUniforms(): PaletteUniforms {
  return {
    count: 0,
    rgb: new Float32Array(MAX_PALETTE_COLORS * 3),
    lab: new Float32Array(MAX_PALETTE_COLORS * 3),
    order: new Uint8Array(MAX_PALETTE_COLORS),
    sorted: false,
  };
}

const EMPTY_PALETTE: RGB[] = [{ r: 0, g: 0, b: 0 }];

function holdsPalette(out: PaletteUniforms, colors: RGB[], count: number, sort: boolean): boolean {
  if (out.count !== count || out.sorted !== sort) return false;
  for (let i = 0; i < count; i++) {
    const c = colors[out.order[i]!]!;
    if (
      out.rgb[i * 3] !== Math.fround(c.r) ||
      out.rgb[i * 3 + 1] !== Math.fround(c.g) ||
      out.rgb[i * 3 + 2] !== Math.fround(c.b)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Packs the first `MAX_PALETTE_COLORS` colors (an empty palette becomes one black entry).
 * `sortDarkToLight` orders them by relative luminance as halftone mode needs.
 */
export function packPaletteUniforms(
  palette: RGB[],
  sortDarkToLight = false,
  out: PaletteUniforms = createPaletteUniforms(),
): PaletteUniforms {
  const colors = palette.length > 0 ? palette : EMPTY_PALETTE;
  const count = Math.min(MAX_PALETTE_COLORS, colors.length);
  if (holdsPalette(out, colors, count, sortDarkToLight)) return out;

  // Stable insertion sort of palette indices, matching Array.prototype.sort.
  out.order.fill(0);
  for (let i = 0; i < count; i++) {
    let slot = i;
    if (sortDarkToLight) {
      const lum = relativeLuminance(colors[i]!);
      while (slot > 0 && relativeLuminance(colors[out.order[slot - 1]!]!) > lum) {
        out.order[slot] = out.order[slot - 1]!;
        slot--;
      }
    }
    out.order[slot] = i;
  }

  out.rgb.fill(0);
  out.lab.fill(0);
  for (let i = 0; i < count; i++) {
    const c = colors[out.order[i]!]!;
    const lab = rgbToOklab(c);
    out.rgb[i * 3] = c.r;
    out.rgb[i * 3 + 1] = c.g;
    out.rgb[i * 3 + 2] = c.b;
    out.lab[i * 3] = lab.L;
    out.lab[i * 3 + 1] = lab.a;
    out.lab[i * 3 + 2] = lab.b;
  }
  out.count = count;
  out.sorted = sortDarkToLight;
  return out;
}

export interface RisoUniforms {
  layerCount: number;
  /** vec3, 0..1 */
  paperRgb: Float32Array;
  /** vec3[8], 0..1 */
  inkRgb: Float32Array;
  /** vec4[8]: (cellSize clamped to >= 2, cos(angle), sin(angle), gain) */
  screen: Float32Array;
  /** vec2[8] */
  offset: Float32Array;
  /** int[8], see `RISO_CHANNEL_MAP` */
  channel: Int32Array;
  /** Hex strings already parsed into paperRgb / inkRgb (null = not yet) */
  paperHex: string | null;
  inkHex: (string | null)[];
}

export function createRisoUniforms(): RisoUniforms {
  return {
    layerCount: 0,
    paperRgb: new Float32Array(3),
    inkRgb: new Float32Array(MAX_RISO_LAYERS * 3),
    screen: new Float32Array(MAX_RISO_LAYERS * 4),
    offset: new Float32Array(MAX_RISO_LAYERS * 2),
    channel: new Int32Array(MAX_RISO_LAYERS),
    paperHex: null,
    inkHex: new Array<string | null>(MAX_RISO_LAYERS).fill(null),
  };
}

function writeHex(hex: string, target: Float32Array, at: number): void {
  const { r, g, b } = hexToRgb(hex);
  target[at] = r / 255;
  target[at + 1] = g / 255;
  target[at + 2] = b / 255;
}

/** Packs paper color and the first 8 ink layers. */
export function packRisoUniforms(
  config: RisoConfig,
  out: RisoUniforms = createRisoUniforms(),
): RisoUniforms {
  if (out.paperHex !== config.paperHex) {
    writeHex(config.paperHex, out.paperRgb, 0);
    out.paperHex = config.paperHex;
  }
  out.layerCount = Math.min(MAX_RISO_LAYERS, config.layers.length);
  for (let i = 0; i < out.layerCount; i++) {
    const layer = config.layers[i]!;
    if (out.inkHex[i] !== layer.hex) {
      writeHex(layer.hex, out.inkRgb, i * 3);
      out.inkHex[i] = layer.hex;
    }
    const rad = (layer.angle * Math.PI) / 180;
    out.screen[i * 4] = Math.max(2, layer.cellSize);
    out.screen[i * 4 + 1] = Math.cos(rad);
    out.screen[i * 4 + 2] = Math.sin(rad);
    out.screen[i * 4 + 3] = layer.gain;
    out.offset[i * 2] = layer.offsetX;
    out.offset[i * 2 + 1] = layer.offsetY;
    out.channel[i] = RISO_CHANNEL_MAP[layer.channel];
  }
  return out;
}

export interface ThresholdTile {
  size: number;
  /** size * size row-major thresholds in [-0.5, 0.5], ready for an R32F upload */
  data: Float32Array;
}

export function encodeThresholdFloatData(algorithm: ThresholdAlgorithmId): ThresholdTile {
  switch (algorithm) {
    case 'bayer-2':
      return { size: 2, data: generateBayerMatrix(2) };
    case 'bayer-4':
      return { size: 4, data: generateBayerMatrix(4) };
    case 'bayer-8':
      return { size: 8, data: generateBayerMatrix(8) };
    case 'blue-noise':
      return { size: BLUE_NOISE_TILE_SIZE, data: generateBlueNoiseTile(BLUE_NOISE_TILE_SIZE) };
  }
}

// ---------------------------------------------------------------------------
// Reference evaluators: TypeScript ports of the GLSL above, reading the same
// packed uniforms. They exist so Node tests can check the shader math against
// the CPU algorithms. Keep each one in step with its GLSL twin.
// ---------------------------------------------------------------------------

export type Rgba = [number, number, number, number];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const fract = (v: number) => v - Math.floor(v);
const roundByte = (v: number) => Math.floor(clamp(v, 0, 255) + 0.5 + ROUND_BIAS);

/** Twin of GLSL `sampleSource`. */
export function referenceSampleSource(
  source: PixelBuffer,
  px: number,
  py: number,
  outputWidth: number,
  outputHeight: number,
  preprocess?: PreprocessOptions,
): Rgba {
  const { width, height, data } = source;
  const scale = preprocess ? Math.max(1, Math.floor(preprocess.pixelScale)) : 1;
  let x0: number;
  let y0: number;
  let x1: number;
  let y1: number;
  if (
    outputWidth === Math.max(1, Math.floor(width / scale)) &&
    outputHeight === Math.max(1, Math.floor(height / scale))
  ) {
    x0 = px * scale;
    y0 = py * scale;
    x1 = Math.min(x0 + scale, width);
    y1 = Math.min(y0 + scale, height);
  } else {
    x0 = Math.floor((px * width) / outputWidth);
    y0 = Math.floor((py * height) / outputHeight);
    x1 = Math.floor(((px + 1) * width + outputWidth - 1) / outputWidth);
    y1 = Math.floor(((py + 1) * height + outputHeight - 1) / outputHeight);
  }

  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const p = (y * width + x) * 4;
      r += data[p]!;
      g += data[p + 1]!;
      b += data[p + 2]!;
      a += data[p + 3]!;
    }
  }
  const count = (x1 - x0) * (y1 - y0);
  r /= count;
  g /= count;
  b /= count;
  a /= count;

  if (preprocess) {
    const { brightness, contrast, gamma, grayscale } = preprocess;
    const contrastFactor = (259 * (contrast + 255)) / (255 * (259 - contrast));
    const tone = (v: number) => {
      const c = clamp(contrastFactor * (v + brightness - 128) + 128, 0, 255);
      return gamma === 1 ? c : Math.pow(c / 255, 1 / Math.max(0.1, gamma)) * 255;
    };
    r = tone(r);
    g = tone(g);
    b = tone(b);
    if (grayscale) r = g = b = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  return [roundByte(r), roundByte(g), roundByte(b), roundByte(a)];
}

/** Twin of GLSL `halftoneSpotThreshold`. */
export function referenceSpotThreshold(
  x: number,
  y: number,
  cellSize: number,
  cos: number,
  sin: number,
): number {
  const cx = fract((x * cos - y * sin) / cellSize) * 2 - 1;
  const cy = fract((x * sin + y * cos) / cellSize) * 2 - 1;
  const dist = Math.sqrt((cx * cx + cy * cy) * 0.5);
  return dist > 1 - SPOT_SNAP ? 1 : dist;
}

/** Twin of GLSL `rgbToOklab` (pow-based cube root). */
export function referenceOklab(r: number, g: number, b: number): [number, number, number] {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const root = (v: number) => Math.pow(Math.max(v, 0), 1 / 3);
  const lr = lin(r);
  const lg = lin(g);
  const lb = lin(b);
  const l = root(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = root(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = root(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Twin of `DITHER_FRAGMENT_SHADER`'s main(). `tile` is null in halftone mode. */
export function referenceDitherPixel(
  src: Rgba,
  px: number,
  py: number,
  options: DitherOptions,
  palette: PaletteUniforms,
  tile: ThresholdTile | null,
): Rgba {
  let index = 0;
  if (tile) {
    const factor = options.algorithm === 'blue-noise' ? BLUE_NOISE_SPREAD : BAYER_SPREAD;
    const spread = 255 * factor * options.strength;
    const offset = tile.data[(py % tile.size) * tile.size + (px % tile.size)]! * spread;
    let target: [number, number, number] = [
      clamp(src[0] + offset, 0, 255),
      clamp(src[1] + offset, 0, 255),
      clamp(src[2] + offset, 0, 255),
    ];
    if (options.useOklab) target = referenceOklab(...target);
    const entries = options.useOklab ? palette.lab : palette.rgb;
    let bestDist = 1e20;
    for (let i = 0; i < palette.count; i++) {
      const d0 = target[0] - entries[i * 3]!;
      const d1 = target[1] - entries[i * 3 + 1]!;
      const d2 = target[2] - entries[i * 3 + 2]!;
      const dist = d0 * d0 + d1 * d1 + d2 * d2;
      if (dist < bestDist) {
        bestDist = dist;
        index = i;
      }
    }
  } else {
    const rad = (options.halftoneAngle * Math.PI) / 180;
    const cell = Math.max(2, options.halftoneCellSize);
    const lum = (0.2126 * src[0] + 0.7152 * src[1] + 0.0722 * src[2]) / 255;
    if (lum >= 1) {
      index = Math.max(0, palette.count - 1);
    } else {
      const threshold = referenceSpotThreshold(px, py, cell, Math.cos(rad), Math.sin(rad));
      const levels = Math.max(1, palette.count - 1);
      const scaled = lum * levels;
      const base = Math.min(levels - 1, Math.floor(scaled));
      const pick = scaled - base > 1 - threshold * options.strength ? base + 1 : base;
      index = Math.min(pick, palette.count - 1);
    }
  }
  return [
    palette.rgb[index * 3]!,
    palette.rgb[index * 3 + 1]!,
    palette.rgb[index * 3 + 2]!,
    src[3],
  ];
}

/** Twin of GLSL `extractInkCoverage`; `channel` is a `RISO_CHANNEL_MAP` code. */
export function referenceInkCoverage(r: number, g: number, b: number, channel: number): number {
  const c = [r, g, b] as const;
  const peak = Math.max(r, g, b);
  if (channel === RISO_CHANNEL_MAP.black) return (255 - peak) / 255;
  if (channel === RISO_CHANNEL_MAP.luminance) {
    return (0.2126 * (255 - r) + 0.7152 * (255 - g) + 0.0722 * (255 - b)) / 255;
  }
  return (peak - c[channel]!) / Math.max(0.0255, peak);
}

/** Twin of `RISOGRAPH_FRAGMENT_SHADER`'s main(). `sample` stands in for `sampleSource`. */
export function referenceRisoPixel(
  sample: (x: number, y: number) => Rgba,
  px: number,
  py: number,
  outputWidth: number,
  outputHeight: number,
  u: RisoUniforms,
): Rgba {
  let r = u.paperRgb[0]!;
  let g = u.paperRgb[1]!;
  let b = u.paperRgb[2]!;
  for (let i = 0; i < u.layerCount; i++) {
    const at = sample(
      clamp(Math.floor(px - u.offset[i * 2]! + 0.5), 0, outputWidth - 1),
      clamp(Math.floor(py - u.offset[i * 2 + 1]! + 0.5), 0, outputHeight - 1),
    );
    const cell = Math.max(2, u.screen[i * 4]!);
    const cos = u.screen[i * 4 + 1]!;
    const sin = u.screen[i * 4 + 2]!;
    const gain = u.screen[i * 4 + 3]!;
    const coverage = clamp(
      referenceInkCoverage(at[0], at[1], at[2], u.channel[i]!) * gain,
      0,
      1,
    );
    if (coverage > referenceSpotThreshold(px, py, cell, cos, sin)) {
      r *= 0.12 + 0.88 * u.inkRgb[i * 3]!;
      g *= 0.12 + 0.88 * u.inkRgb[i * 3 + 1]!;
      b *= 0.12 + 0.88 * u.inkRgb[i * 3 + 2]!;
    }
  }
  const byte = (v: number) => Math.round(clamp(v, 0, 1) * 255);
  return [byte(r), byte(g), byte(b), 255];
}
