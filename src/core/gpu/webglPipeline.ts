import { supportsInkMixing } from '../algorithms';
import type { DitherOptions, PixelBuffer, PreprocessOptions, RisoConfig } from '../types';
import {
  createPaletteUniforms,
  createRisoUniforms,
  DITHER_FRAGMENT_SHADER,
  DITHER_MODE,
  DITHER_UNIFORMS,
  encodeThresholdFloatData,
  FULLSCREEN_VERTEX_SHADER,
  MAX_PALETTE_COLORS,
  MAX_RISO_LAYERS,
  packPaletteUniforms,
  packRisoUniforms,
  RISOGRAPH_FRAGMENT_SHADER,
  RISOGRAPH_UNIFORMS,
  supportsGpuAlgorithm,
  THRESHOLD_ALGORITHMS,
  type ThresholdAlgorithmId,
} from './shaders';

export type GpuSourceInput =
  | HTMLVideoElement
  | HTMLCanvasElement
  | HTMLImageElement
  | ImageBitmap
  | PixelBuffer;

const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  antialias: false,
  alpha: true,
  // The shaders keep straight (unpremultiplied) alpha, like PixelBuffer does.
  premultipliedAlpha: false,
  preserveDrawingBuffer: true,
  powerPreference: 'high-performance',
};

const SOURCE_UNIT = 0;
const THRESHOLD_UNIT = 1;

let webgl2Supported: boolean | undefined;

/** Safe to call anywhere; false outside a browser. The probe runs once. */
export function isWebGL2Supported(): boolean {
  if (typeof document === 'undefined') return false;
  if (webgl2Supported === undefined) {
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      webgl2Supported = gl !== null;
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      webgl2Supported = false;
    }
  }
  return webgl2Supported;
}

type Locations<Name extends string> = Record<Name, WebGLUniformLocation | null>;
type DitherLocations = Locations<(typeof DITHER_UNIFORMS)[number]>;
type RisoLocations = Locations<(typeof RISOGRAPH_UNIFORMS)[number]>;

interface Program<L> {
  program: WebGLProgram;
  uniforms: L;
}

interface ThresholdTexture {
  texture: WebGLTexture;
  size: number;
}

interface Resources {
  vao: WebGLVertexArrayObject;
  dither: Program<DitherLocations>;
  riso: Program<RisoLocations>;
  thresholds: Record<ThresholdAlgorithmId, ThresholdTexture>;
  sourceTexture: WebGLTexture;
  /** Allocated size of sourceTexture; 0 until the first upload */
  sourceWidth: number;
  sourceHeight: number;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('WebGL 2 could not create a shader (context lost?)');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown error';
    gl.deleteShader(shader);
    throw new Error(`Shader compilation failed: ${log}`);
  }
  return shader;
}

function linkProgram<Name extends string>(
  gl: WebGL2RenderingContext,
  fragmentSource: string,
  names: readonly Name[],
): Program<Locations<Name>> {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, FULLSCREEN_VERTEX_SHADER);
  let fragment: WebGLShader | null = null;
  let program: WebGLProgram;
  try {
    fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
    program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? 'unknown error';
      gl.deleteProgram(program);
      throw new Error(`Shader program link failed: ${log}`);
    }
  } finally {
    // The linked program keeps the shaders alive for as long as it needs them.
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
  }
  const uniforms = {} as Locations<Name>;
  for (const name of names) uniforms[name] = gl.getUniformLocation(program, name);
  return { program, uniforms };
}

function createNearestTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

function createThresholdTexture(
  gl: WebGL2RenderingContext,
  algorithm: ThresholdAlgorithmId,
): ThresholdTexture {
  const { size, data } = encodeThresholdFloatData(algorithm);
  const texture = createNearestTexture(gl);
  // R32F sampled with NEAREST is core WebGL 2, so no fallback format is needed.
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, size, size, 0, gl.RED, gl.FLOAT, data);
  return { texture, size };
}

function createResources(gl: WebGL2RenderingContext): Resources {
  // Programs come first: they are the only step that can throw.
  const dither = linkProgram(gl, DITHER_FRAGMENT_SHADER, DITHER_UNIFORMS);
  let riso: Program<RisoLocations>;
  try {
    riso = linkProgram(gl, RISOGRAPH_FRAGMENT_SHADER, RISOGRAPH_UNIFORMS);
  } catch (error) {
    gl.deleteProgram(dither.program);
    throw error;
  }

  const thresholds = {} as Record<ThresholdAlgorithmId, ThresholdTexture>;
  for (const algorithm of THRESHOLD_ALGORITHMS) {
    thresholds[algorithm] = createThresholdTexture(gl, algorithm);
  }
  const sourceTexture = createNearestTexture(gl);

  gl.useProgram(dither.program);
  gl.uniform1i(dither.uniforms.uSource, SOURCE_UNIT);
  gl.uniform1i(dither.uniforms.uThresholdTex, THRESHOLD_UNIT);
  gl.useProgram(riso.program);
  gl.uniform1i(riso.uniforms.uSource, SOURCE_UNIT);

  // The triangle comes from gl_VertexID, so the VAO needs no vertex buffer.
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.disable(gl.DITHER);
  gl.disable(gl.BLEND);
  return { vao, dither, riso, thresholds, sourceTexture, sourceWidth: 0, sourceHeight: 0 };
}

/**
 * Real-time GPU renderer for the algorithms whose pixels are independent.
 *
 * `outputWidth` x `outputHeight` is the final dither grid, i.e. already divided by
 * `pixelScale`, the same size `preprocessBuffer` would return. Any other size
 * area-resamples the source to fit.
 *
 * Render methods return false when the caller should use the CPU path instead.
 */
export class WebGLDitherPipeline {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private maxTextureSize: number;
  private readonly palette = createPaletteUniforms();
  private readonly riso = createRisoUniforms();
  /** Null while the context is lost and after dispose() */
  private resources: Resources | null;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', CONTEXT_ATTRIBUTES);
    if (!gl) throw new Error('WebGL 2 is not available for this canvas');
    this.canvas = canvas;
    this.gl = gl;
    this.resources = createResources(gl);
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
  }

  renderDither(
    source: GpuSourceInput,
    outputWidth: number,
    outputHeight: number,
    options: DitherOptions,
    preprocess?: PreprocessOptions,
  ): boolean {
    const { algorithm } = options;
    // The shader has no ink mixing.
    if (options.mixInks && supportsInkMixing(algorithm)) return false;
    // Dropping colors the shader has no room for would silently change the picture.
    if (!supportsGpuAlgorithm(algorithm) || options.palette.length > MAX_PALETTE_COLORS) {
      return false;
    }
    const res = this.prepare(source, outputWidth, outputHeight);
    if (!res) return false;

    const { gl, palette } = this;
    const u = res.dither.uniforms;
    const halftone = algorithm === 'halftone';
    // Halftone never reads the threshold tile, but its sampler still needs one bound.
    const tile = res.thresholds[halftone ? 'bayer-2' : algorithm];
    packPaletteUniforms(options.palette, halftone, palette);

    gl.useProgram(res.dither.program);
    this.setPreprocessUniforms(u, res, preprocess);
    gl.activeTexture(gl.TEXTURE0 + THRESHOLD_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, tile.texture);

    gl.uniform1i(u.uMode, halftone ? DITHER_MODE.halftone : DITHER_MODE.ordered);
    gl.uniform1i(u.uTileSize, tile.size);
    gl.uniform1i(u.uIsBlueNoise, algorithm === 'blue-noise' ? 1 : 0);
    gl.uniform1f(u.uStrength, options.strength);
    gl.uniform1i(u.uUseOklab, options.useOklab ? 1 : 0);
    gl.uniform3fv(u.uPaletteRgb, palette.rgb);
    gl.uniform3fv(u.uPaletteLab, palette.lab);
    gl.uniform1i(u.uPaletteCount, palette.count);
    const rad = (options.halftoneAngle * Math.PI) / 180;
    gl.uniform1f(u.uHalftoneCellSize, options.halftoneCellSize);
    gl.uniform2f(u.uHalftoneAngle, Math.cos(rad), Math.sin(rad));

    return this.draw();
  }

  renderRisograph(
    source: GpuSourceInput,
    outputWidth: number,
    outputHeight: number,
    config: RisoConfig,
    preprocess?: PreprocessOptions,
  ): boolean {
    if (config.layers.length > MAX_RISO_LAYERS) return false;
    const res = this.prepare(source, outputWidth, outputHeight);
    if (!res) return false;

    const { gl } = this;
    const u = res.riso.uniforms;
    const packed = packRisoUniforms(config, this.riso);

    gl.useProgram(res.riso.program);
    this.setPreprocessUniforms(u, res, preprocess);
    gl.uniform3fv(u.uPaperRgb, packed.paperRgb);
    gl.uniform1i(u.uLayerCount, packed.layerCount);
    gl.uniform3fv(u.uLayerInkRgb, packed.inkRgb);
    gl.uniform4fv(u.uLayerScreen, packed.screen);
    gl.uniform2fv(u.uLayerOffset, packed.offset);
    gl.uniform1iv(u.uLayerChannel, packed.channel);

    return this.draw();
  }

  /** Copies the last rendered frame into a top-down buffer. Throws without a live context. */
  readPixels(): PixelBuffer {
    if (this.isContextLost()) throw new Error('Cannot read pixels: WebGL context is lost');
    const { gl } = this;
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    const stride = width * 4;
    const data = new Uint8ClampedArray(stride * height);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(data.buffer));

    // WebGL returns the bottom row first; swap rows in place.
    const spare = new Uint8ClampedArray(stride);
    for (let top = 0, bottom = height - 1; top < bottom; top++, bottom--) {
      spare.set(data.subarray(top * stride, (top + 1) * stride));
      data.copyWithin(top * stride, bottom * stride, (bottom + 1) * stride);
      data.set(spare, bottom * stride);
    }
    return { width, height, data };
  }

  /** True while rendering is impossible: context lost, not yet restored, or disposed. */
  isContextLost(): boolean {
    return this.resources === null || this.gl.isContextLost();
  }

  /** Frees all GPU objects. The canvas keeps its context, so a new pipeline can reuse it. */
  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    const { gl, resources: res } = this;
    this.resources = null;
    if (!res) return;
    gl.useProgram(null);
    gl.bindVertexArray(null);
    gl.deleteVertexArray(res.vao);
    gl.deleteProgram(res.dither.program);
    gl.deleteProgram(res.riso.program);
    for (const algorithm of THRESHOLD_ALGORITHMS) {
      gl.deleteTexture(res.thresholds[algorithm].texture);
    }
    gl.deleteTexture(res.sourceTexture);
  }

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault(); // Without this the browser never restores the context.
    this.resources = null;
  };

  private readonly handleContextRestored = (): void => {
    try {
      this.resources = createResources(this.gl);
      this.maxTextureSize = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;
    } catch {
      this.resources = null; // Renders keep returning false, so callers stay on the CPU.
    }
  };

  /** Uploads the source and sizes the canvas; null when this frame cannot be drawn. */
  private prepare(
    source: GpuSourceInput,
    outputWidth: number,
    outputHeight: number,
  ): Resources | null {
    const { gl, canvas, resources: res } = this;
    if (!res || gl.isContextLost()) return null;
    const width = Math.floor(outputWidth);
    const height = Math.floor(outputHeight);
    if (!this.fitsTexture(width, height) || !this.uploadSource(source, res)) return null;
    // Guard against extreme per-fragment box-filter loops (> 16x downscale per axis).
    if (res.sourceWidth / width > 16 || res.sourceHeight / height > 16) return null;

    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    // Browsers may quietly allocate less than was asked for.
    if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) return null;
    gl.viewport(0, 0, width, height);
    return res;
  }

  private fitsTexture(width: number, height: number): boolean {
    const max = this.maxTextureSize;
    return width >= 1 && height >= 1 && width <= max && height <= max;
  }

  private uploadSource(source: GpuSourceInput, res: Resources): boolean {
    const { gl } = this;
    let width: number;
    let height: number;
    if ('videoWidth' in source) {
      if (source.readyState < 2) return false; // No decoded frame yet
      width = source.videoWidth;
      height = source.videoHeight;
    } else if ('naturalWidth' in source) {
      width = source.naturalWidth;
      height = source.naturalHeight;
    } else {
      width = source.width;
      height = source.height;
    }
    if (!this.fitsTexture(width, height)) return false;
    if ('data' in source && source.data.length < width * height * 4) return false;

    gl.activeTexture(gl.TEXTURE0 + SOURCE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, res.sourceTexture);
    try {
      if (res.sourceWidth !== width || res.sourceHeight !== height) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        if (gl.getError() !== gl.NO_ERROR) {
          res.sourceWidth = 0;
          res.sourceHeight = 0;
          return false;
        }
        res.sourceWidth = width;
        res.sourceHeight = height;
      }
      // Rows go up in top-down order; the vertex shader's flipped V accounts for it.
      if ('data' in source) {
        const { data } = source;
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
      }
      return true;
    } catch {
      res.sourceWidth = 0;
      res.sourceHeight = 0;
      return false;
    }
  }

  private setPreprocessUniforms(
    u: DitherLocations | RisoLocations,
    res: Resources,
    preprocess: PreprocessOptions | undefined,
  ): void {
    const { gl, canvas } = this;
    gl.uniform2i(u.uSourceSize, res.sourceWidth, res.sourceHeight);
    gl.uniform2i(u.uOutputSize, canvas.width, canvas.height);
    gl.uniform1i(u.uApplyPreprocess, preprocess ? 1 : 0);
    if (!preprocess) return;
    gl.uniform1i(u.uPixelScale, Math.max(1, Math.floor(preprocess.pixelScale)));
    gl.uniform1f(u.uBrightness, preprocess.brightness);
    gl.uniform1f(u.uContrast, preprocess.contrast);
    gl.uniform1f(u.uGamma, preprocess.gamma);
    gl.uniform1i(u.uGrayscale, preprocess.grayscale ? 1 : 0);
  }

  private draw(): boolean {
    const { gl } = this;
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return !gl.isContextLost();
  }
}
