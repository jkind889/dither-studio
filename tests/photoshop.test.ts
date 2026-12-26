import { describe, expect, it } from 'vitest';
import { ALGORITHMS, runDither } from '../src/core/algorithms';
import { BUILTIN_PALETTES, hexToRgb, rgbToHex } from '../src/core/color';
import {
  decodePackBits,
  encodePackBits,
  exportDitherToPsd,
  exportLayeredPsd,
  exportPaletteToAco,
  exportRisographToPsd,
  parseAcoPalette,
  type PsdBlendMode,
  type PsdLayerInput,
} from '../src/core/photoshop';
import { preprocessBuffer } from '../src/core/preprocess';
import {
  DEFAULT_RISO_CONFIG,
  isRisoPixelInked,
  runRisographSeparation,
} from '../src/core/risograph';
import { generateSample } from '../src/core/samples';
import type { DitherOptions, PixelBuffer, RGB, RisoConfig } from '../src/core/types';

/*
 * Behaviour rules. Each test names the rule it enforces.
 *
 * Swatches (.aco)
 *   R1  Export writes a version 1 section, then a version 2 section that adds the names.
 *   R2  A swatch without a name is named by its hex code.
 *   R3  Parsing prefers version 2, including files that hold nothing else, and falls back to
 *       version 1 without names.
 *   R4  RGB, HSB, CMYK and grayscale decode to whole 0..255 channels. Any other color space is
 *       skipped without disturbing its neighbours.
 *   R5  A file that is cut short, or is not a swatch file, throws an Error. It never returns
 *       part of a palette.
 *
 * PackBits
 *   R6  Every row survives encode -> decode and grows by at most one byte per 128.
 *
 * Layered .psd
 *   R7  A layer keeps its exact pixels (colors under zero alpha included), bounds, name, blend
 *       mode, opacity and visibility. The first layer is the bottom one.
 *   R8  The merged preview is the supplied composite, or else the visible layers blended bottom
 *       to top.
 *   R9  An opaque preview is stored as RGB. One with transparency adds an alpha channel and is
 *       matted on white, as Photoshop does.
 *   R10 Sizes a .psd cannot hold, and buffers that do not match their size, throw a RangeError.
 *
 * Risograph
 *   R11 Paper at the bottom, then one multiply layer per ink at 88%, inked exactly where the
 *       studio inks it, under a preview identical to the studio's.
 *
 * Dither
 *   R12 The document always opens looking exactly like the dithered output.
 *   R13 splitInkLayers adds one layer per palette color, and those layers add up to the dithered
 *       output. The layers below them are hidden, so switching an ink off removes it. Above 16
 *       colors the option has no effect.
 *   R14 The source lines up with the output pixel for pixel, even when it is the original-size
 *       image the output was downscaled from.
 */

// --- Fixtures -------------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random RGBA with a mix of clear, translucent and opaque pixels; clear pixels keep their color. */
function noise(width: number, height: number, seed: number, opaque = false): PixelBuffer {
  const random = mulberry32(seed);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < data.length; p += 4) {
    data[p] = random() * 256;
    data[p + 1] = random() * 256;
    data[p + 2] = random() * 256;
    const kind = random();
    data[p + 3] = opaque || kind > 0.6 ? 255 : kind > 0.3 ? random() * 256 : 0;
  }
  return { width, height, data };
}

function solid(width: number, height: number, [r, g, b, a]: number[]): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < data.length; p += 4) data.set([r!, g!, b!, a!], p);
  return { width, height, data };
}

function ditherOptions(palette: RGB[], patch: Partial<DitherOptions> = {}): DitherOptions {
  return {
    algorithm: 'atkinson',
    palette,
    serpentine: true,
    strength: 1,
    halftoneCellSize: 5,
    halftoneAngle: 30,
    useOklab: true,
    ...patch,
  };
}

/** Index of the first differing byte, or -1. Clearer and faster than diffing whole images. */
function firstMismatch(actual: ArrayLike<number>, expected: ArrayLike<number>): number {
  if (actual.length !== expected.length) return Math.min(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) if (actual[i] !== expected[i]) return i;
  return -1;
}

function plane(buffer: PixelBuffer, channel: number): Uint8Array {
  return Uint8Array.from({ length: buffer.data.length / 4 }, (_, i) => buffer.data[i * 4 + channel]!);
}

const be16 = (v: number) => [(v >> 8) & 255, v & 255];
const be32 = (v: number) => [...be16(v >>> 16), ...be16(v & 0xffff)];

// --- Independent .psd reader ----------------------------------------------------------------
// Shares no code with the exporter, and fails if any section is misaligned or mis-sized.

interface ReadLayer {
  name: string;
  unicodeName: string;
  bounds: { top: number; left: number; bottom: number; right: number };
  blendKey: string;
  opacity: number;
  flags: number;
  buffer: PixelBuffer;
}

interface ReadPsd {
  channels: number;
  width: number;
  height: number;
  resolution: Uint8Array;
  /** True when the layer count is negative: the 4th merged plane is the document's transparency. */
  mergedAlpha: boolean;
  layers: ReadLayer[];
  merged: Uint8Array[];
}

function readPsd(file: Uint8Array): ReadPsd {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let at = 0;
  const u8 = () => view.getUint8((at += 1) - 1);
  const u16 = () => view.getUint16((at += 2) - 2);
  const i16 = () => view.getInt16((at += 2) - 2);
  const u32 = () => view.getUint32((at += 4) - 4);
  const i32 = () => view.getInt32((at += 4) - 4);
  const ascii = (n: number) => String.fromCharCode(...file.subarray(at, (at += n)));
  const zeros = (n: number) => {
    for (let i = 0; i < n; i++) expect(u8()).toBe(0);
  };

  /** RLE planes: compression word, a byte count per row of every plane, then the packed rows. */
  const rlePlanes = (planes: number, rows: number, columns: number): Uint8Array[] => {
    expect(u16()).toBe(1);
    const counts = Array.from({ length: planes * rows }, () => u16());
    return Array.from({ length: planes }, (_, p) => {
      const out = new Uint8Array(rows * columns);
      let x = 0;
      for (let y = 0; y < rows; y++) {
        const end = at + counts[p * rows + y]!;
        while (at < end) {
          const header = u8();
          if (header < 128) for (let i = 0; i <= header; i++) out[x++] = u8();
          if (header > 128) out.fill(u8(), x, (x += 257 - header));
        }
        expect(at).toBe(end);
        expect(x).toBe((y + 1) * columns);
      }
      return out;
    });
  };

  // Header
  expect(ascii(4)).toBe('8BPS');
  expect(u16()).toBe(1);
  zeros(6);
  const channels = u16();
  const height = u32();
  const width = u32();
  expect(u16()).toBe(8);
  expect(u16()).toBe(3);

  // Color mode data
  expect(u32()).toBe(0);

  // Image resources: a single ResolutionInfo block
  const resourcesEnd = u32() + at;
  expect(ascii(4)).toBe('8BIM');
  expect(u16()).toBe(1005);
  zeros(2);
  expect(u32()).toBe(16);
  const resolution = file.subarray(at, (at += 16));
  expect(at).toBe(resourcesEnd);

  // Layer and mask information
  const sectionLength = u32();
  const sectionEnd = at + sectionLength;
  expect(sectionLength % 4).toBe(0);
  const infoLength = u32();
  const infoEnd = at + infoLength;
  expect(infoLength % 4).toBe(0);
  const count = i16();

  const records = Array.from({ length: Math.abs(count) }, () => {
    const bounds = { top: i32(), left: i32(), bottom: i32(), right: i32() };
    const channelInfo = Array.from({ length: u16() }, () => ({ id: i16(), length: u32() }));
    expect(channelInfo.map((c) => c.id)).toEqual([-1, 0, 1, 2]);
    expect(ascii(4)).toBe('8BIM');
    const blendKey = ascii(4);
    const opacity = u8();
    zeros(1); // clipping
    const flags = u8();
    zeros(1); // filler
    const extraEnd = u32() + at;
    zeros(8); // no layer mask, no blending ranges
    const nameStart = at;
    const name = ascii(u8());
    zeros((4 - ((at - nameStart) % 4)) % 4);
    expect(ascii(4)).toBe('8BIM');
    expect(ascii(4)).toBe('luni');
    const unicodeEnd = u32() + at;
    const unicodeName = Array.from({ length: u32() }, () => String.fromCharCode(u16())).join('');
    zeros(unicodeEnd - at);
    expect(at).toBe(extraEnd);
    expect((extraEnd - nameStart) % 4).toBe(0);
    return { bounds, channelInfo, blendKey, opacity, flags, name, unicodeName };
  });

  const layers = records.map(({ channelInfo, ...record }): ReadLayer => {
    const { top, left, bottom, right } = record.bounds;
    const data = new Uint8ClampedArray((bottom - top) * (right - left) * 4);
    for (const { id, length } of channelInfo) {
      const start = at;
      const [pixels] = rlePlanes(1, bottom - top, right - left);
      expect(at - start).toBe(length);
      const offset = id === -1 ? 3 : id;
      pixels!.forEach((v, i) => (data[i * 4 + offset] = v));
    }
    return { ...record, buffer: { width: right - left, height: bottom - top, data } };
  });

  expect(infoEnd - at).toBeLessThan(4);
  zeros(infoEnd - at);
  expect(u32()).toBe(0); // global layer mask info
  expect(at).toBe(sectionEnd);

  // Merged composite, which must end the file exactly
  const merged = rlePlanes(channels, height, width);
  expect(at).toBe(file.length);

  return { channels, width, height, resolution, mergedAlpha: count < 0, layers, merged };
}

const isVisible = (layer: ReadLayer) => (layer.flags & 0x02) === 0;

/** Merged preview Photoshop would rebuild from the layers alone. */
function reflatten(psd: ReadPsd): Uint8Array[] {
  const modes: Record<string, PsdBlendMode> = { norm: 'normal', 'mul ': 'multiply' };
  const layers = psd.layers.map((layer): PsdLayerInput => ({
    name: layer.name,
    buffer: layer.buffer,
    opacity: layer.opacity,
    blendMode: modes[layer.blendKey]!,
    visible: isVisible(layer),
  }));
  return readPsd(exportLayeredPsd(psd.width, psd.height, layers)).merged;
}

function expectMergedEquals(psd: ReadPsd, expected: PixelBuffer): void {
  expect([psd.width, psd.height]).toEqual([expected.width, expected.height]);
  for (let c = 0; c < 3; c++) expect(firstMismatch(psd.merged[c]!, plane(expected, c))).toBe(-1);
}

// --- Swatches -------------------------------------------------------------------------------

type RawSwatch = [space: number, w: number, x: number, y: number, z: number, name?: string];

function acoSection(version: number, swatches: RawSwatch[]): number[] {
  return [
    ...be16(version),
    ...be16(swatches.length),
    ...swatches.flatMap(([space, w, x, y, z, name = '']) => [
      ...[space, w, x, y, z].flatMap(be16),
      ...(version === 2
        ? [...be32(name.length + 1), ...[...name, '\0'].flatMap((c) => be16(c.charCodeAt(0)))]
        : []),
    ]),
  ];
}

describe('Adobe Color Swatch (.aco)', () => {
  const palette = ['#161822', '#00838a', '#ff48b0', '#f7f3e8'].map(hexToRgb);
  const names = ['Soy Black', 'Überdruck', '蛍光ピンク', '🦋 Afterglow'];
  const v1Length = 4 + palette.length * 10;

  it('R1: writes both sections byte for byte as Adobe documents them', () => {
    const color = [...be16(0), 0xff, 0xff, 0x48, 0x48, 0xb0, 0xb0, 0, 0];
    expect([...exportPaletteToAco([hexToRgb('#ff48b0')], ['Rö'])]).toEqual([
      ...[0, 1, 0, 1, ...color],
      ...[0, 2, 0, 1, ...color],
      ...[0, 0, 0, 3, 0x00, 0x52, 0x00, 0xf6, 0, 0], // length counts the terminating null
    ]);
  });

  it('R1: round-trips every channel level, every built-in palette, and an empty palette', () => {
    const ramp = Array.from({ length: 256 }, (_, v) => ({ r: v, g: 255 - v, b: (v * 7) % 256 }));
    const bytes = exportPaletteToAco(ramp);
    const view = new DataView(bytes.buffer);
    ramp.forEach((c, i) => {
      const at = 4 + i * 10 + 2;
      expect([0, 2, 4].map((o) => view.getUint16(at + o))).toEqual([c.r * 257, c.g * 257, c.b * 257]);
    });
    expect(parseAcoPalette(bytes).map((s) => s.rgb)).toEqual(ramp);

    for (const { colors } of BUILTIN_PALETTES) {
      const swatches = parseAcoPalette(exportPaletteToAco(colors.map(hexToRgb)));
      expect(swatches.map((s) => s.hex)).toEqual(colors);
    }
    expect(parseAcoPalette(exportPaletteToAco([]))).toEqual([]);
  });

  it('R1: clamps and rounds out-of-range channels, and rejects more swatches than fit', () => {
    const [swatch] = parseAcoPalette(exportPaletteToAco([{ r: -20, g: 127.6, b: 900 }]));
    expect(swatch!.rgb).toEqual({ r: 0, g: 128, b: 255 });
    const tooMany = new Array<RGB>(65536).fill({ r: 0, g: 0, b: 0 });
    expect(() => exportPaletteToAco(tooMany)).toThrow(RangeError);
  });

  it('R2: names swatches by hex when a name is missing or blank, and ignores spare names', () => {
    const named = (given?: string[]) =>
      parseAcoPalette(exportPaletteToAco(palette, given)).map((s) => s.name);
    const hexes = palette.map(rgbToHex);
    expect(named()).toEqual(hexes);
    expect(named(['Ink', ''])).toEqual(['Ink', ...hexes.slice(1)]);
    expect(named([...names, 'spare'])).toEqual(names);
  });

  it('R3: reads names from version 2, whether or not version 1 precedes it', () => {
    const bytes = exportPaletteToAco(palette, names);
    const expected = palette.map((rgb, i) => ({ rgb, hex: rgbToHex(rgb), name: names[i] }));
    expect(parseAcoPalette(bytes)).toStrictEqual(expected);
    // Adobe's own Pantone, HKS and Focoltone libraries start directly at version 2
    expect(parseAcoPalette(bytes.slice(v1Length))).toStrictEqual(expected);
    // A view into a larger buffer must not read from the buffer's start
    const padded = new Uint8Array(bytes.length + 12).fill(0xee);
    padded.set(bytes, 7);
    expect(parseAcoPalette(padded.subarray(7, 7 + bytes.length))).toStrictEqual(expected);
  });

  it('R3: falls back to version 1, without inventing names', () => {
    const v1 = exportPaletteToAco(palette, names).slice(0, v1Length);
    const expected = palette.map((rgb) => ({ rgb, hex: rgbToHex(rgb) }));
    expect(parseAcoPalette(v1)).toStrictEqual(expected);
    expect(parseAcoPalette(Uint8Array.from([...v1, 0, 3, 0, 9, 1, 2]))).toStrictEqual(expected);
  });

  it('R3: reads files as Photoshop ships them: swatch groups appended, names behind a key', () => {
    const swatches: RawSwatch[] = [
      [0, 65535, 0, 0, 0, '$$$/Presets/Swatches/RGBRed=RGB Red'],
      [8, 1000, 0, 0, 0, '$$$/Presets/Swatches/10Gray=10% Gray'],
      [0, 0, 0, 0, 0, 'a = b'],
      [0, 0, 0, 0, 0, ''],
    ];
    const groups = [...'8BIMphry'].map((c) => c.charCodeAt(0));
    const file = [...acoSection(1, swatches), ...acoSection(2, swatches), ...groups, 0, 0, 0, 2, 9, 9];
    expect(parseAcoPalette(Uint8Array.from(file))).toStrictEqual([
      { rgb: { r: 255, g: 0, b: 0 }, hex: '#ff0000', name: 'RGB Red' },
      { rgb: { r: 230, g: 230, b: 230 }, hex: '#e6e6e6', name: '10% Gray' },
      { rgb: { r: 0, g: 0, b: 0 }, hex: '#000000', name: 'a = b' },
      { rgb: { r: 0, g: 0, b: 0 }, hex: '#000000' },
    ]);
  });

  it.each<[string, RawSwatch, string]>([
    ['RGB', [0, 65535, 0, 32896, 0], '#ff0080'],
    ['HSB pure red (Adobe spec)', [1, 0, 65535, 65535, 0], '#ff0000'],
    ['HSB full turn', [1, 65535, 65535, 65535, 0], '#ff0000'],
    ['HSB green', [1, 21845, 65535, 65535, 0], '#00ff00'],
    ['HSB blue', [1, 43690, 65535, 65535, 0], '#0000ff'],
    ['HSB unsaturated', [1, 12345, 0, 65535, 0], '#ffffff'],
    ['HSB "Warming Filter (81)" (Photoshop)', [1, 8010, 60292, 60292, 0], '#ebb113'],
    ['CMYK pure cyan (Adobe spec)', [2, 0, 65535, 65535, 65535], '#00ffff'],
    ['CMYK no ink', [2, 65535, 65535, 65535, 65535], '#ffffff'],
    ['CMYK black plate only', [2, 65535, 65535, 65535, 0], '#000000'],
    ['CMYK half cyan, half black', [2, 32896, 65535, 65535, 32896], '#408080'],
    ['Grayscale "White" (Photoshop)', [8, 0, 0, 0, 0], '#ffffff'],
    ['Grayscale "50% Gray" (Photoshop)', [8, 5000, 0, 0, 0], '#808080'],
    ['Grayscale "Black" (Photoshop)', [8, 10000, 0, 0, 0], '#000000'],
    ['Grayscale past 100% ink', [8, 65535, 0, 0, 0], '#000000'],
  ])('R4: decodes %s', (_, swatch, hex) => {
    for (const version of [1, 2]) {
      const [decoded] = parseAcoPalette(Uint8Array.from(acoSection(version, [swatch])));
      expect(decoded!.hex).toBe(hex);
      expect(decoded!.rgb).toEqual(hexToRgb(hex));
    }
  });

  it('R4: skips Lab, wide CMYK and unknown spaces and keeps neighbours with their own names', () => {
    const swatches: RawSwatch[] = [
      [7, 9725, 65036, 65036, 0, 'Lab'],
      [0, 65535, 65535, 0, 0, 'Yellow'],
      [9, 100, 200, 300, 400, 'Wide CMYK'],
      [8, 10000, 0, 0, 0, 'Black'],
      [4242, 1, 2, 3, 4, 'Unknown'],
    ];
    const v1 = acoSection(1, swatches);
    const v2 = acoSection(2, swatches);
    expect(parseAcoPalette(Uint8Array.from(v1)).map((s) => s.hex)).toEqual(['#ffff00', '#000000']);
    expect(parseAcoPalette(Uint8Array.from([...v1, ...v2])).map((s) => s.name)).toEqual(['Yellow', 'Black']);
    expect(parseAcoPalette(Uint8Array.from(acoSection(2, [swatches[0]!])))).toEqual([]);
  });

  it('R5: rejects the file at every possible cut, except where version 1 ends cleanly', () => {
    const bytes = exportPaletteToAco(palette, names);
    for (let length = 0; length < bytes.length; length++) {
      const cut = bytes.slice(0, length);
      if (length === v1Length) expect(parseAcoPalette(cut)).toHaveLength(palette.length);
      else expect(() => parseAcoPalette(cut), `cut at ${length}`).toThrow(/\.aco/);
    }
  });

  it('R5: rejects other files and impossible lengths with a message that says why', () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(() => parseAcoPalette(png)).toThrow(/not .*\.aco.*version/i);
    expect(() => parseAcoPalette(new Uint8Array(64))).toThrow(/version 0/);
    const endlessName = [0, 2, 0, 1, ...new Array<number>(10).fill(0), 0xff, 0xff, 0xff, 0xff, 0, 65];
    expect(() => parseAcoPalette(Uint8Array.from(endlessName))).toThrow(/name/);
  });
});

// --- PackBits -------------------------------------------------------------------------------

describe('PackBits', () => {
  it('R6: matches the worked example in Apple Technical Note TN1023', () => {
    const plain = [
      ...[0xaa, 0xaa, 0xaa, 0x80, 0x00, 0x2a, 0xaa, 0xaa, 0xaa, 0xaa, 0x80, 0x00],
      ...[0x2a, 0x22, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa],
    ];
    const packed = [
      ...[0xfe, 0xaa, 0x02, 0x80, 0x00, 0x2a, 0xfd, 0xaa],
      ...[0x03, 0x80, 0x00, 0x2a, 0x22, 0xf7, 0xaa],
    ];
    expect([...encodePackBits(Uint8Array.from(plain))]).toEqual(packed);
    expect([...decodePackBits(Uint8Array.from(packed), plain.length)]).toEqual(plain);
  });

  const random = mulberry32(7);
  it.each<[string, (i: number) => number]>([
    ['one long run', () => 200],
    ['all different', (i) => (i * 37) % 251],
    ['alternating', (i) => (i % 2) * 255],
    ['pairs', (i) => (i >> 1) % 2],
    ['triples', (i) => Math.floor(i / 3) % 5],
    ['runs of growing length', (i) => Math.floor(Math.sqrt(i * 8 + 1))],
    ['literal then run', (i) => (i < 130 ? i : 9)],
    ['run then literal', (i) => (i < 130 ? 9 : i % 256)],
    ['two-tone dither', () => (random() < 0.5 ? 15 : 244)],
    ['full noise', () => Math.floor(random() * 256)],
  ])('R6: round-trips %s at lengths 0..300', (_, valueAt) => {
    for (let length = 0; length <= 300; length++) {
      const row = Uint8Array.from({ length }, (_unused, i) => valueAt(i));
      const packed = encodePackBits(row);
      expect(firstMismatch(decodePackBits(packed, length), row)).toBe(-1);
      expect(packed.length).toBeLessThanOrEqual(length + Math.ceil(length / 128));
    }
  });

  it('R6: splits long runs and literals at 128 and never emits the reserved 0x80 header', () => {
    expect([...encodePackBits(new Uint8Array(300).fill(5))]).toEqual([0x81, 5, 0x81, 5, 0xd5, 5]);
    const ramp = Uint8Array.from({ length: 129 }, (_, i) => i);
    expect([...encodePackBits(ramp)]).toEqual([127, ...ramp.subarray(0, 128), 0, 128]);
  });

  it('R6: decodes no-op headers and refuses streams that are short, long or cut off', () => {
    expect([...decodePackBits(Uint8Array.from([0x80, 0xff, 7, 0x80]), 2)]).toEqual([7, 7]);
    for (const bad of [[], [0xff], [0xff, 7], [0x02, 1, 2], [0xfd, 7], [0x03, 1, 2, 3, 4]]) {
      expect(() => decodePackBits(Uint8Array.from(bad), 3)).toThrow(/PackBits/);
    }
  });
});

// --- Layered .psd ---------------------------------------------------------------------------

describe('Layered .psd', () => {
  it('writes an 8-bit RGB header and 72 pixels per inch', () => {
    const psd = readPsd(exportLayeredPsd(37, 23, [{ name: 'A', buffer: noise(37, 23, 1, true) }]));
    expect(psd).toMatchObject({ width: 37, height: 23, channels: 3, mergedAlpha: false });
    expect([...psd.resolution]).toEqual([0, 72, 0, 0, 0, 1, 0, 1, 0, 72, 0, 0, 0, 1, 0, 1]);
  });

  it('R7: keeps pixels, blend mode, opacity and visibility for every combination', () => {
    const keys: Record<PsdBlendMode, string> = {
      normal: 'norm',
      multiply: 'mul ',
      screen: 'scrn',
      darken: 'dark',
      lighten: 'lite',
    };
    const layers: PsdLayerInput[] = [];
    for (const blendMode of Object.keys(keys) as PsdBlendMode[]) {
      for (const visible of [true, false]) {
        for (const opacity of [0, 1, 224, 255]) {
          const name = `${blendMode} ${visible} ${opacity}`;
          layers.push({ name, buffer: noise(9, 7, layers.length), blendMode, visible, opacity });
        }
      }
    }
    const psd = readPsd(exportLayeredPsd(9, 7, layers));
    expect(psd.layers.map((l) => l.name)).toEqual(layers.map((l) => l.name));
    psd.layers.forEach((read, i) => {
      const given = layers[i]!;
      expect(read.blendKey).toBe(keys[given.blendMode!]);
      expect(read.opacity).toBe(given.opacity);
      expect(isVisible(read)).toBe(given.visible);
      expect(read.bounds).toEqual({ top: 0, left: 0, bottom: 7, right: 9 });
      expect(firstMismatch(read.buffer.data, given.buffer.data)).toBe(-1);
    });
  });

  it('R7: defaults to a visible normal layer at full opacity, and clamps opacity', () => {
    const buffer = noise(4, 4, 3);
    const psd = readPsd(
      exportLayeredPsd(4, 4, [
        { name: 'default', buffer },
        { name: 'low', buffer, opacity: -9 },
        { name: 'high', buffer, opacity: 999.4 },
      ]),
    );
    expect(psd.layers[0]).toMatchObject({ blendKey: 'norm', opacity: 255 });
    expect(isVisible(psd.layers[0]!)).toBe(true);
    expect(psd.layers.map((l) => l.opacity)).toEqual([255, 0, 255]);
  });

  it.each([[1, 1], [1, 9], [2, 3], [3, 2], [127, 2], [128, 3], [129, 2], [300, 1], [257, 5]])(
    'R7: keeps every pixel at %i×%i, for noisy and flat images',
    (width, height) => {
      const layers = [
        { name: 'noisy', buffer: noise(width, height, width * height) },
        { name: 'flat', buffer: solid(width, height, [12, 200, 7, 90]) },
      ];
      const psd = readPsd(exportLayeredPsd(width, height, layers));
      psd.layers.forEach((read, i) => {
        expect(firstMismatch(read.buffer.data, layers[i]!.buffer.data)).toBe(-1);
      });
    },
  );

  it('R7: keeps names of any length and script, with an ASCII copy for older readers', () => {
    const buffer = solid(2, 2, [1, 2, 3, 255]);
    const names = ['', 'A', 'AB', 'ABC', 'ABCD', 'Überdruck 蛍光 🦋', 'x'.repeat(300)];
    const { layers } = readPsd(exportLayeredPsd(2, 2, names.map((name) => ({ name, buffer }))));
    expect(layers.map((l) => l.unicodeName)).toEqual(names);
    expect(layers.map((l) => l.name)).toEqual([
      ...names.slice(0, 5),
      '?berdruck ?? ?',
      'x'.repeat(255),
    ]);
  });

  it('R7: gives layers smaller or larger than the canvas their own bounds', () => {
    const base = solid(6, 5, [10, 20, 30, 255]);
    const small = solid(2, 3, [200, 0, 0, 255]);
    const large = solid(9, 8, [0, 0, 0, 0]);
    const psd = readPsd(
      exportLayeredPsd(6, 5, [
        { name: 'base', buffer: base },
        { name: 'small', buffer: small },
        { name: 'large', buffer: large },
      ]),
    );
    expect(psd.layers.map((l) => [l.bounds.right, l.bounds.bottom])).toEqual([[6, 5], [2, 3], [9, 8]]);
    const red = Array.from({ length: 30 }, (_, i) => (i % 6 < 2 && i < 18 ? 200 : 10));
    expect([...psd.merged[0]!]).toEqual(red);
  });

  it('R8: stores a supplied composite untouched', () => {
    const composite = noise(11, 6, 99, true);
    const layers = [{ name: 'unrelated', buffer: noise(11, 6, 5) }];
    expectMergedEquals(readPsd(exportLayeredPsd(11, 6, layers, composite)), composite);
  });

  it('R8: blends every mode at full and partial opacity', () => {
    const backdrop = [255, 100, 200, 255];
    const source = [255, 200, 25, 255];
    const blended: Record<PsdBlendMode, number[]> = {
      normal: [255, 200, 25],
      multiply: [255, (100 * 200) / 255, (200 * 25) / 255],
      screen: [255, 300 - (100 * 200) / 255, 225 - (200 * 25) / 255],
      darken: [255, 100, 25],
      lighten: [255, 200, 200],
    };
    for (const blendMode of Object.keys(blended) as PsdBlendMode[]) {
      for (const opacity of [0, 128, 255]) {
        const { merged } = readPsd(
          exportLayeredPsd(2, 1, [
            { name: 'backdrop', buffer: solid(2, 1, backdrop) },
            { name: 'source', buffer: solid(2, 1, source), blendMode, opacity },
          ]),
        );
        const t = opacity / 255;
        const expected = blended[blendMode].map((v, c) => Math.round(backdrop[c]! * (1 - t) + v * t));
        expect(merged.map((p) => p[0]), `${blendMode} at ${opacity}`).toEqual(expected);
      }
    }
  });

  it('R8: leaves hidden layers out and lets blend modes pass plain color through clear areas', () => {
    const merged = (layers: PsdLayerInput[]) =>
      readPsd(exportLayeredPsd(1, 1, layers)).merged.map((p) => p[0]);
    const paper = { name: 'paper', buffer: solid(1, 1, [240, 230, 210, 255]) };
    const ink = { name: 'ink', buffer: solid(1, 1, [255, 72, 176, 255]), blendMode: 'multiply' as const };
    expect(merged([paper, { ...ink, visible: false }])).toEqual([240, 230, 210]);
    expect(merged([ink])).toEqual([255, 72, 176]);
    expect(merged([{ ...paper, visible: false }, ink])).toEqual([255, 72, 176]);
  });

  it('R9: stores transparency as a merged alpha channel over a white matte', () => {
    const buffer = noise(19, 13, 21);
    for (const composite of [undefined, buffer]) {
      const psd = readPsd(exportLayeredPsd(19, 13, [{ name: 'cutout', buffer }], composite));
      expect(psd).toMatchObject({ channels: 4, mergedAlpha: true });
      const alpha = plane(buffer, 3);
      expect(firstMismatch(psd.merged[3]!, alpha)).toBe(-1);
      for (let c = 0; c < 3; c++) {
        const matted = plane(buffer, c).map((v, i) =>
          Math.round((v * alpha[i]! + 255 * (255 - alpha[i]!)) / 255),
        );
        expect(firstMismatch(psd.merged[c]!, matted)).toBe(-1);
      }
    }
  });

  it('R9: notices a single translucent pixel, wherever it is', () => {
    for (const index of [0, 7, 34]) {
      const buffer = solid(7, 5, [40, 90, 160, 255]);
      buffer.data[index * 4 + 3] = 254;
      const psd = readPsd(exportLayeredPsd(7, 5, [{ name: 'almost opaque', buffer }]));
      expect(psd).toMatchObject({ channels: 4, mergedAlpha: true });
      expect(psd.merged[3]![index]).toBe(254);
    }
  });

  it('R10: rejects sizes and buffers a .psd cannot hold', () => {
    const buffer = noise(4, 4, 1);
    const layer = { name: 'Ink', buffer };
    for (const side of [0, -1, 1.5, Number.NaN, 30001]) {
      expect(() => exportLayeredPsd(side, 4, [layer])).toThrow(RangeError);
      expect(() => exportLayeredPsd(4, side, [layer])).toThrow(RangeError);
    }
    expect(() => exportLayeredPsd(4, 4, [])).toThrow(RangeError);
    expect(() => exportLayeredPsd(4, 4, [layer], noise(4, 5, 1))).toThrow(RangeError);
    const short = { width: 4, height: 4, data: buffer.data.slice(0, 60) };
    const uneven = { width: 2.5, height: 4, data: buffer.data };
    const wide = { width: 70000, height: 1, data: new Uint8ClampedArray(70000 * 4) };
    for (const bad of [short, uneven, wide]) {
      expect(() => exportLayeredPsd(4, 4, [{ name: 'Ink', buffer: bad }])).toThrow(/"Ink"/);
    }
    expect(() => exportLayeredPsd(4, 4, [layer], short)).toThrow(RangeError);
  });
});

// --- Risograph ------------------------------------------------------------------------------

describe('Risograph .psd', () => {
  const custom: RisoConfig = {
    paperHex: '#fff',
    layers: [
      { ...DEFAULT_RISO_CONFIG.layers[0]!, name: 'Zinnober №5', hex: '#e34234', channel: 'luminance' },
      { ...DEFAULT_RISO_CONFIG.layers[1]!, name: 'Never prints', gain: 0 },
    ],
  };

  it.each<[string, RisoConfig]>([
    ['the default inks', DEFAULT_RISO_CONFIG],
    ['custom inks, one of which never prints', custom],
    ['paper only', { paperHex: '#f6f1e4', layers: [] }],
  ])('R11: separates %s into editable plates', (_, config) => {
    const source = generateSample('rotunda-glow', 61, 43);
    const psd = readPsd(exportRisographToPsd(source, config));
    const [paper, ...plates] = psd.layers;

    expect(psd.layers).toHaveLength(1 + config.layers.length);
    expect(paper).toMatchObject({ unicodeName: 'Paper Stock', blendKey: 'norm', opacity: 255 });
    const { r, g, b } = hexToRgb(config.paperHex);
    expect(firstMismatch(paper!.buffer.data, solid(61, 43, [r, g, b, 255]).data)).toBe(-1);

    plates.forEach((plate, i) => {
      const ink = config.layers[i]!;
      expect(plate).toMatchObject({ unicodeName: ink.name, blendKey: 'mul ', opacity: 224 });
      expect(isVisible(plate)).toBe(true);
      const { data } = plate.buffer;
      const color = hexToRgb(ink.hex);
      let wrong = 0;
      for (let y = 0; y < 43; y++) {
        for (let x = 0; x < 61; x++) {
          const p = (y * 61 + x) * 4;
          const inked = isRisoPixelInked(source, ink, x, y);
          if (data[p + 3] !== (inked ? 255 : 0)) wrong++;
          if (inked && (data[p] !== color.r || data[p + 1] !== color.g || data[p + 2] !== color.b)) wrong++;
        }
      }
      expect(wrong).toBe(0);
    });

    expect(psd.channels).toBe(3);
    expectMergedEquals(psd, runRisographSeparation(source, config).buffer);
  });

  it('R11: looks the same once Photoshop re-blends the plates (within 1 level of 255)', () => {
    const psd = readPsd(exportRisographToPsd(generateSample('editorial-grid', 80, 60), DEFAULT_RISO_CONFIG));
    reflatten(psd).forEach((blended, c) => {
      const worst = blended.reduce((max, v, i) => Math.max(max, Math.abs(v - psd.merged[c]![i]!)), 0);
      expect(worst).toBeLessThanOrEqual(1);
    });
  });
});

// --- Dither ---------------------------------------------------------------------------------

describe('Dither .psd', () => {
  const palette = BUILTIN_PALETTES.find((p) => p.id === 'riso-pink-teal')!.colors.map(hexToRgb);
  const opaque = generateSample('sphere-wedge', 48, 36);
  const cutout = noise(48, 36, 77);

  it.each<[string, PixelBuffer, boolean, boolean, string[]]>([
    ['output alone', opaque, false, false, ['Dithered Output']],
    ['output over its source', opaque, true, false, ['Original Source', 'Dithered Output']],
    ['split inks alone', opaque, false, true, ['(Dithered Output)', '1', '2', '3', '4']],
    ['split inks with source', opaque, true, true, ['(Original Source)', '(Dithered Output)', '1', '2', '3', '4']],
    ['transparent output alone', cutout, false, false, ['Dithered Output']],
    ['transparent output with source', cutout, true, false, ['(Original Source)', 'Dithered Output']],
    ['transparent split inks alone', cutout, false, true, ['(Dithered Output)', '1', '2', '3', '4']],
    [
      'transparent split inks with source',
      cutout,
      true,
      true,
      ['(Original Source)', '(Dithered Output)', '1', '2', '3', '4'],
    ],
  ])('R12, R13: exports %s', (_, image, withSource, splitInkLayers, stack) => {
    const result = runDither(image, ditherOptions(palette));
    const bytes = exportDitherToPsd(result, withSource ? image : undefined, { splitInkLayers });
    const psd = readPsd(bytes);

    // Hidden layers are shown in brackets; ink layers are named "Ink N #hex"
    const seen = psd.layers.map((l) => {
      const label = l.name.replace(/^Ink (\d) (#[0-9a-f]{6})$/, (_all, n: string, hex: string) => {
        expect(hex).toBe(rgbToHex(palette[Number(n) - 1]!));
        return n;
      });
      return isVisible(l) ? label : `(${label})`;
    });
    expect(seen).toEqual(stack);
    for (const layer of psd.layers) expect(layer).toMatchObject({ blendKey: 'norm', opacity: 255 });

    const byName = (name: string) => psd.layers.find((l) => l.name === name)!.buffer.data;
    expect(firstMismatch(byName('Dithered Output'), result.buffer.data)).toBe(-1);
    if (withSource) expect(firstMismatch(byName('Original Source'), image.data)).toBe(-1);

    // The preview is the dithered output, and so is what Photoshop rebuilds from the layers
    expect(psd.mergedAlpha).toBe(image === cutout);
    if (image === opaque) expectMergedEquals(psd, result.buffer);
    else expect(firstMismatch(psd.merged[3]!, plane(result.buffer, 3))).toBe(-1);
    reflatten(psd).forEach((p, c) => expect(firstMismatch(p, psd.merged[c]!)).toBe(-1));
  });

  it('R13: gives each pixel to exactly one ink, for every algorithm and for unused inks', () => {
    for (const { id: algorithm } of ALGORITHMS) {
      for (const image of [opaque, cutout]) {
        const result = runDither(image, ditherOptions(palette, { algorithm }));
        const { layers } = readPsd(exportDitherToPsd(result, undefined, { splitInkLayers: true }));
        const inks = layers.slice(1);
        expect(inks).toHaveLength(palette.length);
        const rebuilt = new Uint8ClampedArray(result.buffer.data.length);
        const owners = new Uint8Array(result.indices.length);
        for (const { buffer } of inks) {
          for (let i = 0; i < owners.length; i++) {
            if (buffer.data[i * 4 + 3] === 0) continue;
            owners[i] = owners[i]! + 1;
            rebuilt.set(buffer.data.subarray(i * 4, i * 4 + 4), i * 4);
          }
        }
        const shown = result.buffer.data.map((v, i) => (result.buffer.data[i | 3] === 0 ? 0 : v));
        expect(firstMismatch(rebuilt, shown), algorithm).toBe(-1);
        expect(Math.max(...owners), algorithm).toBe(1);
      }
    }
  });

  it('R13: splits 16 colors, and leaves larger palettes unsplit', () => {
    const colors = (n: number) => Array.from({ length: n }, (_, i) => ({ r: i * 14, g: 255 - i * 12, b: 90 }));
    const count = (n: number) => {
      const result = runDither(opaque, ditherOptions(colors(n)));
      return readPsd(exportDitherToPsd(result, opaque, { splitInkLayers: true })).layers.length;
    };
    expect(count(16)).toBe(2 + 16);
    expect(count(17)).toBe(2);
  });

  it('R14: brings an original-size source onto the dithered pixel grid', () => {
    const original = generateSample('rotunda-glow', 101, 67);
    const neutral = { brightness: 0, contrast: 0, gamma: 1, grayscale: false };
    for (const pixelScale of [1, 2, 3, 6]) {
      const prepared = preprocessBuffer(original, { ...neutral, pixelScale });
      const result = runDither(prepared, ditherOptions(palette));
      const [source] = readPsd(exportDitherToPsd(result, original)).layers;
      expect(source!.bounds).toMatchObject({ right: prepared.width, bottom: prepared.height });
      expect(firstMismatch(source!.buffer.data, prepared.data)).toBe(-1);
    }
  });

  it('R14: rejects a source that cannot be the image the output came from', () => {
    const result = runDither(opaque, ditherOptions(palette));
    for (const [width, height] of [[36, 48], [47, 36], [96, 36], [10, 10]] as const) {
      expect(() => exportDitherToPsd(result, noise(width, height, 1))).toThrow(RangeError);
    }
  });
});
