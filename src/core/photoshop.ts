import { hexToRgb, MAX_INKS, rgbToHex } from './color';
import { addBorder } from './page';
import { preprocessBuffer } from './preprocess';
import { isRisoPixelInked, runRisographSeparation } from './risograph';
import type { DitherResult, PixelBuffer, RGB, RisoConfig } from './types';

/** Backed by a plain ArrayBuffer, so callers can hand it straight to `new Blob([bytes])` */
type FileBytes = Uint8Array<ArrayBuffer>;

export interface AcoSwatch {
  rgb: RGB;
  hex: string;
  /** Only version 2 swatch files store names */
  name?: string;
}

export type PsdBlendMode = 'normal' | 'multiply' | 'screen' | 'darken' | 'lighten';

export interface PsdLayerInput {
  name: string;
  /** Sits at the canvas's top-left corner; may be smaller or larger than the canvas */
  buffer: PixelBuffer;
  /** Layer opacity (0..255, default 255) */
  opacity?: number;
  /** Default 'normal' */
  blendMode?: PsdBlendMode;
  /** Default true */
  visible?: boolean;
}

export interface DitherPsdOptions {
  /** Add one editable layer per palette color. Ignored above `MAX_INKS` colors (default: false) */
  splitInkLayers?: boolean;
  /** Pixels per inch that the document opens at (default: 72) */
  ppi?: number;
  /** Added around the picture as a layer of its own, in pixels of the document */
  border?: { size: number; color: RGB } | null;
}

function exportWithBorder(
  layers: PsdLayerInput[],
  composite: PixelBuffer,
  { ppi, border }: Pick<DitherPsdOptions, 'ppi' | 'border'>,
): FileBytes {
  if (!border?.size) return exportLayeredPsd(composite.width, composite.height, layers, composite, ppi);
  const { size, color } = border;
  const sheet = addBorder(composite, size, color);
  const { width, height } = sheet;
  const paper = createInkPlate(width, height, color, () => 255);
  return exportLayeredPsd(
    width,
    height,
    [
      { name: 'Border', buffer: paper },
      ...layers.map((layer) => ({ ...layer, buffer: addBorder(layer.buffer, size, null) })),
    ],
    sheet,
    ppi,
  );
}

function toByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

/** Growable big-endian writer: both Adobe formats are big-endian throughout. */
class FileWriter {
  private bytes = new Uint8Array(4096);
  private view = new DataView(this.bytes.buffer);
  private length = 0;

  /** Appends `size` zero bytes and returns where they start. */
  private claim(size: number): number {
    const start = this.length;
    this.length += size;
    if (this.length > this.bytes.length) {
      const grown = new Uint8Array(Math.max(this.length, this.bytes.length * 2));
      grown.set(this.bytes);
      this.bytes = grown;
      this.view = new DataView(grown.buffer);
    }
    return start;
  }

  zeros(count: number): void {
    this.claim(count);
  }

  u8(v: number): void {
    const at = this.claim(1);
    this.view.setUint8(at, v);
  }

  /** Negative values are stored as two's complement, so this also writes signed fields. */
  u16(v: number): void {
    const at = this.claim(2);
    this.view.setUint16(at, v);
  }

  u32(v: number): void {
    const at = this.claim(4);
    this.view.setUint32(at, v);
  }

  ascii(text: string): void {
    for (let i = 0; i < text.length; i++) this.u8(text.charCodeAt(i));
  }

  utf16(text: string): void {
    for (let i = 0; i < text.length; i++) this.u16(text.charCodeAt(i));
  }

  raw(data: Uint8Array): void {
    const at = this.claim(data.length);
    this.bytes.set(data, at);
  }

  /** Writes `body` behind its own byte length, zero-padded to a multiple of 4. */
  section(body: () => void): void {
    const start = this.claim(4);
    body();
    const size = this.length - start - 4;
    this.zeros((4 - (size % 4)) % 4);
    this.view.setUint32(start, this.length - start - 4);
  }

  finish(): FileBytes {
    return this.bytes.slice(0, this.length);
  }
}

// --- Adobe Color Swatch (.aco) --------------------------------------------------------------

const ACO_RGB = 0;
const ACO_HSB = 1;
const ACO_CMYK = 2;
const ACO_GRAYSCALE = 8;
const ACO_MAX_SWATCHES = 0xffff;

/**
 * Serializes a palette as an Adobe Color Swatch file: a version 1 section for Photoshop 6 and
 * older, then the same colors as version 2 with their names. Unnamed swatches are labelled
 * with their hex code.
 */
export function exportPaletteToAco(palette: RGB[], names: string[] = []): FileBytes {
  if (palette.length > ACO_MAX_SWATCHES) {
    throw new RangeError(`An .aco file holds at most ${ACO_MAX_SWATCHES} swatches`);
  }

  const out = new FileWriter();
  for (const version of [1, 2]) {
    out.u16(version);
    out.u16(palette.length);
    palette.forEach((color, i) => {
      out.u16(ACO_RGB);
      out.u16(toByte(color.r) * 257);
      out.u16(toByte(color.g) * 257);
      out.u16(toByte(color.b) * 257);
      out.u16(0);
      if (version === 2) {
        const name = names[i] || rgbToHex(color);
        out.u32(name.length + 1); // counts the terminating null
        out.utf16(name);
        out.u16(0);
      }
    });
  }
  return out.finish();
}

/** Hue, saturation and brightness as fractions 0..1, to unrounded 0..255 channels. */
function hsbToRgb(h: number, s: number, v: number): RGB {
  const channel = (n: number) => {
    const k = (n + h * 6) % 6;
    return 255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return { r: channel(5), g: channel(3), b: channel(1) };
}

/** Reads a swatch's four 16-bit components, or returns null for an unsupported color space. */
function decodeAcoColor(space: number, w: number, x: number, y: number, z: number): RGB | null {
  switch (space) {
    case ACO_RGB:
      return { r: w / 257, g: x / 257, b: y / 257 };
    case ACO_HSB:
      return hsbToRgb(w / 65535, x / 65535, y / 65535);
    case ACO_CMYK: {
      // Stored inverted (0 = 100% ink), so each value is already the light an ink lets through
      const k = z / 65535;
      return { r: (w / 257) * k, g: (x / 257) * k, b: (y / 257) * k };
    }
    case ACO_GRAYSCALE: {
      // Ink coverage, although Adobe's spec does not say so and several published parsers read
      // it the other way round: Photoshop's bundled palette has White = 0 and Black = 10000
      const v = 255 * (1 - w / 10000);
      return { r: v, g: v, b: v };
    }
    default:
      return null;
  }
}

/**
 * Reads an Adobe Color Swatch file. Uses the version 2 section when there is one, because only
 * that has names. RGB, HSB, CMYK and grayscale swatches are converted to sRGB (CMYK without an
 * ink profile); swatches in any other color space are left out.
 */
export function parseAcoPalette(bytes: Uint8Array): AcoSwatch[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  /** Steps over `size` bytes and returns where they start. */
  const take = (size: number, what: string): number => {
    const start = offset;
    offset += size;
    if (offset > view.byteLength) {
      throw new Error(
        `Truncated .aco file: ${what} needs ${offset} bytes but the file has ${view.byteLength}`,
      );
    }
    return start;
  };

  const readHeader = () => {
    const at = take(4, 'section header');
    return { version: view.getUint16(at), count: view.getUint16(at + 2) };
  };

  const readName = (): string => {
    const length = view.getUint32(take(4, 'name length'));
    const at = take(length * 2, 'swatch name');
    let name = '';
    for (let i = 0; i < length; i++) {
      const unit = view.getUint16(at + i * 2);
      if (unit === 0) break;
      name += String.fromCharCode(unit);
    }
    // Photoshop's bundled palettes prefix a translation key: "$$$/Presets/Swatches/White=White"
    return name.replace(/^\$\$\$\/[^=]*=/, '');
  };

  const readSwatches = ({ version, count }: { version: number; count: number }): AcoSwatch[] => {
    const swatches: AcoSwatch[] = [];
    for (let i = 0; i < count; i++) {
      const at = take(10, `swatch ${i + 1} of ${count}`);
      const decoded = decodeAcoColor(
        view.getUint16(at),
        view.getUint16(at + 2),
        view.getUint16(at + 4),
        view.getUint16(at + 6),
        view.getUint16(at + 8),
      );
      const name = version === 2 ? readName() : '';
      if (!decoded) continue;
      const rgb = { r: toByte(decoded.r), g: toByte(decoded.g), b: toByte(decoded.b) };
      swatches.push({ rgb, hex: rgbToHex(rgb), ...(name ? { name } : {}) });
    }
    return swatches;
  };

  const header = readHeader();
  if (header.version !== 1 && header.version !== 2) {
    throw new Error(`Not an Adobe Color Swatch (.aco) file: unknown version ${header.version}`);
  }
  const swatches = readSwatches(header);
  if (header.version === 2 || offset === view.byteLength) return swatches;
  const next = readHeader();
  return next.version === 2 ? readSwatches(next) : swatches;
}

// --- PackBits -------------------------------------------------------------------------------

/** Longest possible packed row: one extra header byte per 128 incompressible bytes. */
function packedBound(length: number): number {
  return length + Math.ceil(length / 128);
}

/** Packs `row` into `out` starting at `at`, and returns the offset after the last byte written. */
function packRow(row: Uint8Array, out: Uint8Array, at: number): number {
  const n = row.length;
  let start = 0;
  while (start < n) {
    const limit = Math.min(n, start + 128);
    let end = start + 1;
    while (end < limit && row[end] === row[start]) end++;

    if (end - start >= 2) {
      out[at++] = 257 - (end - start);
      out[at++] = row[start]!;
    } else {
      // Only a run of 3 is worth ending a literal for: a pair costs the same inside it
      while (end < limit && !(row[end] === row[end + 1] && row[end] === row[end + 2])) end++;
      out[at++] = end - start - 1;
      for (let i = start; i < end; i++) out[at++] = row[i]!;
    }
    start = end;
  }
  return at;
}

/** Compresses bytes with PackBits, the run-length scheme .psd files use for each row. */
export function encodePackBits(bytes: Uint8Array): FileBytes {
  const out = new Uint8Array(packedBound(bytes.length));
  return out.slice(0, packRow(bytes, out, 0));
}

/** Expands a PackBits stream that must hold exactly `length` bytes. */
export function decodePackBits(packed: Uint8Array, length: number): FileBytes {
  const out = new Uint8Array(length);
  let from = 0;
  let to = 0;
  while (from < packed.length) {
    const header = packed[from++]!;
    if (header === 128) continue; // reserved as a no-op
    const isRun = header > 128;
    const count = isRun ? 257 - header : header + 1;
    const stored = isRun ? 1 : count;
    if (from + stored > packed.length || to + count > length) {
      throw new Error(`Corrupt PackBits data: packet at byte ${from - 1} does not fit`);
    }
    if (isRun) out.fill(packed[from]!, to, to + count);
    else out.set(packed.subarray(from, from + count), to);
    from += stored;
    to += count;
  }
  if (to !== length) {
    throw new Error(`Corrupt PackBits data: expected ${length} bytes but found ${to}`);
  }
  return out;
}

// --- Layered .psd ---------------------------------------------------------------------------

const PSD_MAX_SIDE = 30000;
const PSD_RESOLUTION_INFO = 1005;
const PSD_COMPRESSION_RLE = 1;
/** Set by Photoshop 5+ on every layer: bit 4 of the flags is meaningful (and clear) */
const PSD_FLAG_DEFAULT = 0x08;
const PSD_FLAG_HIDDEN = 0x02;

/** Layer channel ids in file order, with their byte offsets in an RGBA pixel */
const PSD_LAYER_CHANNELS = [
  { id: -1, offset: 3 },
  { id: 0, offset: 0 },
  { id: 1, offset: 1 },
  { id: 2, offset: 2 },
];

const PSD_BLENDS: Record<
  PsdBlendMode,
  { key: string; blend: (below: number, above: number) => number }
> = {
  normal: { key: 'norm', blend: (_below, above) => above },
  multiply: { key: 'mul ', blend: (below, above) => (below * above) / 255 },
  screen: { key: 'scrn', blend: (below, above) => below + above - (below * above) / 255 },
  darken: { key: 'dark', blend: (below, above) => Math.min(below, above) },
  lighten: { key: 'lite', blend: (below, above) => Math.max(below, above) },
};

/** One 8-bit channel, compressed row by row */
interface PackedPlane {
  /** Packed byte count of each row */
  counts: Uint16Array;
  rows: Uint8Array;
}

function packPlane({ width, height, data }: PixelBuffer, offset: number): PackedPlane {
  const row = new Uint8Array(width);
  const counts = new Uint16Array(height);
  const packed = new Uint8Array(height * packedBound(width));
  let end = 0;
  for (let y = 0; y < height; y++) {
    let p = y * width * 4 + offset;
    for (let x = 0; x < width; x++) {
      row[x] = data[p]!;
      p += 4;
    }
    const start = end;
    end = packRow(row, packed, start);
    counts[y] = end - start;
  }
  return { counts, rows: packed.slice(0, end) };
}

/** Compression code, then every plane's row byte counts, then every plane's packed rows. */
function writePlanes(out: FileWriter, planes: PackedPlane[]): void {
  out.u16(PSD_COMPRESSION_RLE);
  for (const { counts } of planes) {
    for (const count of counts) out.u16(count);
  }
  for (const { rows } of planes) out.raw(rows);
}

function isOpaque({ width, height, data }: PixelBuffer): boolean {
  const end = width * height * 4;
  for (let p = 3; p < end; p += 4) {
    if (data[p] !== 255) return false;
  }
  return true;
}

/** Blends the visible layers bottom to top over a transparent canvas, as Photoshop does. */
function flattenLayers(width: number, height: number, layers: PsdLayerInput[]): PixelBuffer {
  const visible = layers
    .filter((layer) => layer.visible !== false)
    .map(({ buffer, opacity, blendMode }) => ({
      buffer,
      opacity: toByte(opacity ?? 255) / 255,
      blend: PSD_BLENDS[blendMode ?? 'normal'].blend,
    }));
  const out = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let alpha = 0;

      for (const { buffer, opacity, blend } of visible) {
        if (x >= buffer.width || y >= buffer.height) continue;
        const p = (y * buffer.width + x) * 4;
        const cover = (buffer.data[p + 3]! / 255) * opacity;
        if (cover === 0) continue;

        // The blend mode only applies where there is something below to blend with
        const total = cover + alpha * (1 - cover);
        const below = (alpha * (1 - cover)) / total;
        const blended = (alpha * cover) / total;
        const plain = ((1 - alpha) * cover) / total;
        const lr = buffer.data[p]!;
        const lg = buffer.data[p + 1]!;
        const lb = buffer.data[p + 2]!;
        r = r * below + blend(r, lr) * blended + lr * plain;
        g = g * below + blend(g, lg) * blended + lg * plain;
        b = b * below + blend(b, lb) * blended + lb * plain;
        alpha = total;
      }

      const dst = (y * width + x) * 4;
      out[dst] = Math.round(r);
      out[dst + 1] = Math.round(g);
      out[dst + 2] = Math.round(b);
      out[dst + 3] = Math.round(alpha * 255);
    }
  }

  return { width, height, data: out };
}

/**
 * Photoshop stores a translucent merged preview already blended onto white, next to its alpha.
 * Readers undo that blend, so skipping it would shift every soft edge.
 */
function matteOnWhite({ width, height, data }: PixelBuffer): PixelBuffer {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < out.length; p += 4) {
    const alpha = data[p + 3]!;
    const white = 255 * (255 - alpha);
    out[p] = Math.round((data[p]! * alpha + white) / 255);
    out[p + 1] = Math.round((data[p + 1]! * alpha + white) / 255);
    out[p + 2] = Math.round((data[p + 2]! * alpha + white) / 255);
    out[p + 3] = alpha;
  }
  return { width, height, data: out };
}

function assertSize(width: number, height: number, label: string): void {
  for (const side of [width, height]) {
    if (!Number.isInteger(side) || side < 1 || side > PSD_MAX_SIDE) {
      throw new RangeError(
        `${label} is ${width}×${height}, but a .psd holds 1 to ${PSD_MAX_SIDE} pixels per side`,
      );
    }
  }
}

function assertPixels({ width, height, data }: PixelBuffer, label: string): void {
  assertSize(width, height, label);
  if (data.length < width * height * 4) {
    throw new RangeError(
      `${label} is ${width}×${height} but holds only ${data.length} of ${width * height * 4} bytes`,
    );
  }
}

/**
 * Writes an 8-bit RGB layered Photoshop document. `layers[0]` is the bottom layer. All pixel
 * data is PackBits-compressed.
 *
 * `composite` is the merged preview that thumbnails and flat readers show; without one, the
 * visible layers are blended to make it. A preview with transparency is stored as RGB + alpha.
 */
export function exportLayeredPsd(
  width: number,
  height: number,
  layers: PsdLayerInput[],
  composite?: PixelBuffer,
  ppi = 72,
): FileBytes {
  assertSize(width, height, 'Canvas');
  if (layers.length === 0) throw new RangeError('A layered .psd needs at least one layer');
  for (const { name, buffer } of layers) assertPixels(buffer, `Layer "${name}"`);
  if (composite) {
    assertPixels(composite, 'Composite');
    if (composite.width !== width || composite.height !== height) {
      throw new RangeError(
        `Composite is ${composite.width}×${composite.height} but the canvas is ${width}×${height}`,
      );
    }
  }

  const merged = composite ?? flattenLayers(width, height, layers);
  const translucent = !isOpaque(merged);
  const preview = translucent ? matteOnWhite(merged) : merged;
  const packedLayers = layers.map(({ buffer }) =>
    PSD_LAYER_CHANNELS.map(({ id, offset }) => ({ id, plane: packPlane(buffer, offset) })),
  );

  const out = new FileWriter();

  // File header
  out.ascii('8BPS');
  out.u16(1); // version
  out.zeros(6);
  out.u16(translucent ? 4 : 3); // channels in the merged preview
  out.u32(height);
  out.u32(width);
  out.u16(8); // bits per channel
  out.u16(3); // RGB

  // Color mode data: none for RGB
  out.u32(0);

  // Image resources
  out.section(() => {
    out.ascii('8BIM');
    out.u16(PSD_RESOLUTION_INFO);
    out.u16(0); // unnamed
    out.section(() => {
      for (let axis = 0; axis < 2; axis++) {
        out.u32(Math.round(ppi * 65536)); // 16.16 fixed point
        out.u16(1); // pixels per inch
        out.u16(1); // show the side in inches
      }
    });
  });

  // Layer and mask information
  out.section(() => {
    out.section(() => {
      // A negative count marks the preview's 4th channel as the document's transparency
      out.u16(translucent ? -layers.length : layers.length);

      layers.forEach(({ name, buffer, opacity, blendMode, visible }, i) => {
        out.u32(0); // top
        out.u32(0); // left
        out.u32(buffer.height);
        out.u32(buffer.width);
        out.u16(PSD_LAYER_CHANNELS.length);
        for (const { id, plane } of packedLayers[i]!) {
          out.u16(id);
          out.u32(2 + plane.counts.length * 2 + plane.rows.length);
        }
        out.ascii('8BIM');
        out.ascii(PSD_BLENDS[blendMode ?? 'normal'].key);
        out.u8(toByte(opacity ?? 255));
        out.u8(0); // not clipped to the layer below
        out.u8(visible === false ? PSD_FLAG_DEFAULT | PSD_FLAG_HIDDEN : PSD_FLAG_DEFAULT);
        out.u8(0);
        out.section(() => {
          out.u32(0); // no layer mask
          out.u32(0); // default blending ranges
          // Pascal string padded to 4 bytes. It has no declared encoding, so it stays ASCII...
          const plainName = name.replace(/[^\x20-\x7e]/gu, '?').slice(0, 255);
          out.u8(plainName.length);
          out.ascii(plainName);
          out.zeros(3 - (plainName.length % 4));
          // ...and the exact name follows as Unicode, which is what Photoshop shows
          out.ascii('8BIM');
          out.ascii('luni');
          out.section(() => {
            out.u32(name.length);
            out.utf16(name);
          });
        });
      });

      for (const channels of packedLayers) {
        for (const { plane } of channels) writePlanes(out, [plane]);
      }
    });
    out.u32(0); // no global layer mask
  });

  // Merged preview
  const previewChannels = translucent ? [0, 1, 2, 3] : [0, 1, 2];
  writePlanes(
    out,
    previewChannels.map((offset) => packPlane(preview, offset)),
  );
  return out.finish();
}

/**
 * Builds a single-color layer shaped by alpha alone. Keeping the color under clear pixels too
 * avoids dark fringes when the layer is resampled, and compresses to almost nothing.
 */
function createInkPlate(
  width: number,
  height: number,
  ink: RGB,
  alphaAt: (x: number, y: number) => number,
): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  let p = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data[p] = ink.r;
      data[p + 1] = ink.g;
      data[p + 2] = ink.b;
      data[p + 3] = alphaAt(x, y);
      p += 4;
    }
  }
  return { width, height, data };
}

/** Layer equivalent of the 88% ink translucency in `runRisographSeparation` */
const RISO_INK_OPACITY = Math.round(0.88 * 255);

/**
 * Exports a Risograph separation as editable Photoshop layers: paper stock at the bottom and
 * one multiply layer per ink, screened exactly like the studio preview.
 */
export function exportRisographToPsd(
  source: PixelBuffer,
  config: RisoConfig,
  options: Pick<DitherPsdOptions, 'ppi' | 'border'> = {},
): FileBytes {
  const { width, height } = source;
  const layers: PsdLayerInput[] = [
    {
      name: 'Paper Stock',
      buffer: createInkPlate(width, height, hexToRgb(config.paperHex), () => 255),
    },
    ...config.layers.map((layer): PsdLayerInput => ({
      name: layer.name,
      buffer: createInkPlate(width, height, hexToRgb(layer.hex), (x, y) =>
        isRisoPixelInked(source, layer, x, y) ? 255 : 0,
      ),
      blendMode: 'multiply',
      opacity: RISO_INK_OPACITY,
    })),
  ];
  return exportWithBorder(layers, runRisographSeparation(source, config).buffer, options);
}

/**
 * Brings the source onto the dithered pixel grid. The studio dithers a `pixelScale` downscale of
 * the loaded image, so an original-size source gets that same area-averaged downscale.
 */
function alignSource(source: PixelBuffer, width: number, height: number): PixelBuffer {
  if (source.width === width && source.height === height) return source;
  const longestSide = Math.max(source.width, source.height);
  for (let pixelScale = 2; pixelScale <= longestSide; pixelScale++) {
    if (
      Math.max(1, Math.floor(source.width / pixelScale)) === width &&
      Math.max(1, Math.floor(source.height / pixelScale)) === height
    ) {
      return preprocessBuffer(source, {
        pixelScale,
        brightness: 0,
        contrast: 0,
        gamma: 1,
        grayscale: false,
      });
    }
  }
  throw new RangeError(
    `Source is ${source.width}×${source.height}, which does not scale down to the ` +
      `${width}×${height} dithered output`,
  );
}

/**
 * Exports a dithered result as a Photoshop document that opens looking exactly like it: the
 * optional source at the bottom, then the dithered output.
 *
 * With `splitInkLayers`, every palette color also gets its own layer on top. The layers below
 * stay in the document but hidden, so switching an ink off actually removes it.
 */
export function exportDitherToPsd(
  result: DitherResult,
  source?: PixelBuffer,
  options: DitherPsdOptions = {},
): FileBytes {
  const { buffer, indices, palette } = result;
  const { width, height, data } = buffer;
  const splitInks = options.splitInkLayers === true && palette.length <= MAX_INKS;
  const layers: PsdLayerInput[] = [];

  if (source) {
    layers.push({
      name: 'Original Source',
      buffer: alignSource(source, width, height),
      // Hidden wherever it would show through: under soft edges, or when an ink is switched off
      visible: !splitInks && isOpaque(buffer),
    });
  }

  layers.push({ name: 'Dithered Output', buffer, visible: !splitInks });

  if (splitInks) {
    palette.forEach((ink, index) => {
      layers.push({
        name: `Ink ${index + 1} ${rgbToHex(ink)}`,
        buffer: createInkPlate(width, height, ink, (x, y) => {
          const i = y * width + x;
          return indices[i] === index ? data[i * 4 + 3]! : 0;
        }),
      });
    });
  }

  return exportWithBorder(layers, buffer, options);
}
