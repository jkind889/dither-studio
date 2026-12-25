import { compilePalette, findNearestColorIndex, oklabToRgb, rgbToOklab } from './color';
import type { OKLab, PixelBuffer, RGB } from './types';

export interface GifFrameIndexed {
  indices: Uint8Array;
  delayMs: number;
}

export interface GifFrameRgba {
  buffer: PixelBuffer;
  delayMs: number;
}

export interface GifEncodeOptions {
  /** Zero loops forever. Null or negative omits the loop extension. */
  loopCount?: number | null;
}

class GifWriter {
  private bytes = new Uint8Array(1024);
  length = 0;

  byte(value: number) {
    if (this.length === this.bytes.length) {
      const larger = new Uint8Array(this.length * 2);
      larger.set(this.bytes);
      this.bytes = larger;
    }
    this.bytes[this.length++] = value;
  }

  word(value: number) {
    this.byte(value);
    this.byte(value >> 8);
  }

  ascii(value: string) {
    for (const char of value) this.byte(char.charCodeAt(0));
  }

  setBlockSize(offset: number) {
    this.bytes[offset] = this.length - offset - 1;
  }

  finish() {
    return this.bytes.slice(0, this.length);
  }
}

function writeImageData(out: GifWriter, pixels: Uint8Array, minimum: number, table: Int32Array) {
  out.byte(minimum);
  const clear = 1 << minimum;
  let width = minimum + 1;
  let next = clear + 2;
  let bits = 0;
  let count = 0;
  let block = out.length;
  out.byte(0);

  function emit(code: number) {
    bits |= code << count;
    count += width;
    while (count >= 8) {
      out.byte(bits);
      bits >>>= 8;
      count -= 8;
      if (out.length - block === 256) {
        out.setBlockSize(block);
        block = out.length;
        out.byte(0);
      }
    }
    // The decoder learns each entry one code later. Apply this after
    // writing the current code, including the final prefix before EOI.
    if (next === 1 << width && width < 12) width++;
  }

  table.fill(0);
  emit(clear);
  let prefix = pixels[0]!;
  for (let i = 1; i < pixels.length; i++) {
    const suffix = pixels[i]!;
    const key = (prefix << 8) | suffix;
    // Half-full at most. Each slot packs a 20-bit key and a 12-bit code.
    let slot = Math.imul(key, 0x9e3779b1) >>> 19;
    while (table[slot] && table[slot]! >>> 12 !== key) slot = (slot + 1) & 8191;
    if (table[slot]) {
      prefix = table[slot]! & 4095;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      table[slot] = (key << 12) | next++;
    } else {
      emit(clear);
      table.fill(0);
      next = clear + 2;
      width = minimum + 1;
    }
    prefix = suffix;
  }
  emit(prefix);
  emit(clear + 1);
  if (count) out.byte(bits);
  out.setBlockSize(block);
  if (out.length > block + 1) out.byte(0);
}

function checkDimensions(width: number, height: number) {
  for (const size of [width, height]) {
    if (!Number.isInteger(size) || size < 1 || size > 65535) {
      throw new RangeError('GIF width and height must be integers in 1..65535');
    }
  }
}

export function encodeIndexedGif(
  frames: GifFrameIndexed[], width: number, height: number, palette: RGB[],
  { loopCount = 0 }: GifEncodeOptions = {},
): Uint8Array {
  checkDimensions(width, height);
  if (!frames.length) throw new RangeError('GIF requires at least one frame');
  if (!palette.length || palette.length > 256) throw new RangeError('GIF palette must have 1..256 colors');
  for (const { indices, delayMs } of frames) {
    if (indices.length !== width * height) throw new RangeError('Incorrect GIF frame index length');
    if (!Number.isFinite(delayMs)) throw new RangeError('Invalid GIF delay');
    for (let i = 0; i < indices.length; i++) {
      if (indices[i]! >= palette.length) throw new RangeError('GIF palette index out of range');
    }
  }

  const out = new GifWriter();
  const depth = Math.max(1, Math.ceil(Math.log2(palette.length)));
  out.ascii('GIF89a');
  out.word(width);
  out.word(height);
  out.byte(0xf0 | (depth - 1));
  out.word(0); // background index and aspect ratio
  for (let i = 0; i < 1 << depth; i++) {
    out.byte(palette[i]?.r ?? 0);
    out.byte(palette[i]?.g ?? 0);
    out.byte(palette[i]?.b ?? 0);
  }
  if (loopCount !== null && loopCount >= 0) {
    out.byte(0x21);
    out.byte(0xff);
    out.byte(11);
    out.ascii('NETSCAPE2.0');
    out.byte(3);
    out.byte(1);
    out.word(Math.min(65535, loopCount));
    out.byte(0);
  }

  const table = new Int32Array(8192);
  let remainderCs = 0;
  for (const { indices, delayMs } of frames) {
    out.byte(0x21);
    out.byte(0xf9);
    out.byte(4);
    out.byte(0);
    const exactCs = delayMs / 10 + remainderCs;
    const roundedCs = Math.round(exactCs);
    const clampedCs = Math.min(65535, Math.max(2, roundedCs));
    remainderCs = roundedCs === clampedCs ? exactCs - clampedCs : 0;
    out.word(clampedCs);
    out.word(0); // transparent index (unused) and terminator
    out.byte(0x2c);
    out.word(0);
    out.word(0);
    out.word(width);
    out.word(height);
    out.byte(0);
    writeImageData(out, indices, Math.max(2, depth), table);
  }
  out.byte(0x3b);
  return out.finish();
}

// GIF frames are opaque. Flatten partial alpha onto white paper.
function pixel(data: Uint8ClampedArray, i: number) {
  const alpha = data[i + 3]! / 255;
  const white = 255 - data[i + 3]!;
  return (Math.round(data[i]! * alpha + white) << 16)
    | (Math.round(data[i + 1]! * alpha + white) << 8)
    | Math.round(data[i + 2]! * alpha + white);
}

function rgb(key: number): RGB {
  return { r: key >> 16, g: (key >> 8) & 255, b: key & 255 };
}

function colorBox(points: OKLab[]) {
  let axis: keyof OKLab = 'L';
  let score = 0;
  for (const channel of ['L', 'a', 'b'] as const) {
    let low = Infinity;
    let high = -Infinity;
    for (const p of points) {
      low = Math.min(low, p[channel]);
      high = Math.max(high, p[channel]);
    }
    const spread = (high - low) ** 2 * points.length;
    if (spread > score) {
      axis = channel;
      score = spread;
    }
  }
  return { points, axis, score };
}

function sharedPalette(frames: GifFrameRgba[], limit: number): RGB[] {
  const unique = new Set<number>();
  outer: for (const { buffer: { data } } of frames) {
    for (let i = 0; i < data.length; i += 4) {
      unique.add(pixel(data, i));
      if (unique.size > limit) break outer;
    }
  }
  if (unique.size <= limit) return Array.from(unique, rgb);

  // Bound median-cut work independently of animation length. Jitter each
  // stratum deterministically to avoid aliasing periodic dither patterns.
  const area = frames[0]!.buffer.data.length / 4;
  const total = frames.length * area;
  const count = Math.min(total, 16384);
  const samples: OKLab[] = [];
  let seed = 42;
  for (let i = 0; i < count; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const pos = Math.floor((i + seed / 2 ** 32) * total / count);
    const data = frames[Math.floor(pos / area)]!.buffer.data;
    samples.push(rgbToOklab(rgb(pixel(data, (pos % area) * 4))));
  }
  const boxes = [colorBox(samples)];
  while (boxes.length < limit) {
    const box = boxes.reduce((a, b) => a.score >= b.score ? a : b);
    if (!box.score) break;
    const { points, axis } = box;
    points.sort((a, b) => a[axis] - b[axis]);
    // Split by midpoint value (not sample count) so sparse ink is never averaged into paper.
    const lowVal = points[0]![axis];
    const highVal = points[points.length - 1]![axis];
    const midVal = (lowVal + highVal) * 0.5;
    let split = points.findIndex(p => p[axis] > midVal);
    if (split <= 0 || split >= points.length) {
      split = points.findIndex(p => p[axis] > lowVal);
    }
    if (split <= 0 || split >= points.length) break;
    const right = points.splice(split);
    boxes[boxes.indexOf(box)] = colorBox(points);
    boxes.push(colorBox(right));
  }
  return boxes.map(({ points }) => {
    let L = 0, a = 0, b = 0;
    for (const p of points) {
      L += p.L;
      a += p.a;
      b += p.b;
    }
    const n = points.length;
    return oklabToRgb({ L: L / n, a: a / n, b: b / n });
  });
}

export function encodeRgbaGif(
  frames: GifFrameRgba[], maxColors = 32, options?: GifEncodeOptions,
): Uint8Array {
  if (!frames.length) throw new RangeError('GIF requires at least one frame');
  const { width, height } = frames[0]!.buffer;
  checkDimensions(width, height);
  for (const { buffer, delayMs } of frames) {
    if (buffer.width !== width || buffer.height !== height || buffer.data.length !== width * height * 4) {
      throw new RangeError('Inconsistent GIF frame dimensions or RGBA length');
    }
    if (!Number.isFinite(delayMs)) throw new RangeError('Invalid GIF delay');
  }
  const safeMax = Number.isFinite(maxColors) ? Math.round(maxColors) : 32;
  const limit = Math.max(2, Math.min(256, safeMax));
  const palette = sharedPalette(frames, limit);
  const compiled = compilePalette(palette);
  const cache = new Map<number, number>();
  const indexed = frames.map(({ buffer: { data }, delayMs }) => {
    const indices = new Uint8Array(width * height);
    for (let i = 0; i < indices.length; i++) {
      const key = pixel(data, i * 4);
      let index = cache.get(key);
      if (index === undefined) {
        const { r, g, b } = rgb(key);
        index = findNearestColorIndex(r, g, b, compiled, true);
        if (cache.size < 65536) cache.set(key, index);
      }
      indices[i] = index;
    }
    return { indices, delayMs };
  });
  return encodeIndexedGif(indexed, width, height, palette, options);
}
